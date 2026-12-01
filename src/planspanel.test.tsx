import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { PlanEntry } from "./bindings";
import { PlansPanel } from "./components/PlansPanel";
import { testEntryWith, testStatus } from "./fixtures";

const SECTIONS = [
	"SCOPING",
	"EXECUTING",
	"QUEUED",
	"REBASING",
	"EVERGREENING",
	"COMPLETED",
	"CANCELLED",
];

function panelProps(
	plans: PlanEntry[],
	selected: {
		plan: string;
		role: "scoping" | "executing" | "evergreening" | "rebasing";
	} | null = null,
) {
	return {
		plans,
		selected,
		onSelect: vi.fn(),
		onNewPlan: vi.fn(),
		onExecute: vi.fn(),
		onCancel: vi.fn(),
		onSetMode: vi.fn(),
		onSetEvergreen: vi.fn(),
	};
}

async function openMenu(
	user: ReturnType<typeof userEvent.setup>,
	planTitle: string,
) {
	await user.click(
		screen.getByRole("button", { name: `Plan options for ${planTitle}` }),
	);
}

function menuOf(planTitle: string) {
	const group = planGroupFor(planTitle);
	const menu = group.querySelector(".pdrop");
	if (menu === null) throw new Error(`menu missing for ${planTitle}`);
	return menu as HTMLElement;
}

function planGroupFor(planTitle: string) {
	const header = screen
		.getAllByRole("button")
		.find((node) => node.textContent?.includes(planTitle)) as
		| HTMLElement
		| undefined;
	if (header === undefined) throw new Error(`plan missing: ${planTitle}`);
	const group = header.closest(".plan-group");
	if (group === null) throw new Error("plan missing");
	return group as HTMLElement;
}

function scopingPlan() {
	return testEntryWith(
		"2026-09-25.10-54-59",
		"scoping",
		"Parallel sessions",
		true,
		[testStatus("scoping")],
	);
}

function executingPlan() {
	return testEntryWith("2026-09-25.10-54-59.slug", "executing", "Shiny", true, [
		testStatus("scoping"),
		testStatus("executing"),
	]);
}

function rebasingPlan() {
	return testEntryWith(
		"2026-09-25.10-54-59.rebasing",
		"rebasing",
		"Shiny",
		true,
		[testStatus("scoping"), testStatus("executing"), testStatus("rebasing")],
	);
}

function evergreeningPlan() {
	return testEntryWith(
		"2026-09-25.10-54-59.green",
		"evergreening",
		"Shiny",
		true,
		[
			testStatus("scoping"),
			testStatus("executing"),
			testStatus("rebasing"),
			testStatus("evergreening"),
		],
	);
}

function sectionHeaders() {
	return screen
		.getAllByText(
			/^(SCOPING|EXECUTING|QUEUED|REBASING|EVERGREENING|COMPLETED|CANCELLED)$/,
		)
		.map((node) => node.textContent);
}

function planGroup(headerName: string) {
	const group = screen
		.getByRole("button", { name: headerName })
		.closest(".plan-group");
	if (group === null) throw new Error("plan missing");
	return group as HTMLElement;
}

describe("plans panel", () => {
	describe("sections", () => {
		test("shows a hover-only plus next to scoping", async () => {
			const props = panelProps([scopingPlan()]);
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			const plus = screen.getByRole("button", { name: "New plan" });
			expect(plus.textContent).toBe("+");
			await user.click(plus);
			expect(props.onNewPlan).toHaveBeenCalledTimes(1);
		});

		test("renders all sections in fixed order", () => {
			render(
				<PlansPanel
					{...panelProps([executingPlan(), scopingPlan(), rebasingPlan()])}
				/>,
			);
			expect(sectionHeaders()).toEqual(SECTIONS);
		});

		test("still renders sections without plans", () => {
			render(<PlansPanel {...panelProps([])} />);
			expect(sectionHeaders()).toEqual(SECTIONS);
		});
	});

	describe("finished sections", () => {
		function completedPlan() {
			return testEntryWith("done", "completed", "Done", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]);
		}

		function cancelledPlan() {
			return testEntryWith("gone", "cancelled", "Gone", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]);
		}

		test("hides completed and cancelled by default", () => {
			render(
				<PlansPanel
					{...panelProps(
						[scopingPlan(), executingPlan(), completedPlan(), cancelledPlan()],
						null,
					)}
				/>,
			);
			expect(screen.getByText("Parallel sessions")).toBeInTheDocument();
			expect(screen.getByText("Shiny")).toBeInTheDocument();
			expect(screen.queryByText("Done")).toBeNull();
			expect(screen.queryByText("Gone")).toBeNull();
			expect(sectionHeaders()).toEqual(SECTIONS);
		});

		test("toggle reveals and hides on click with aria", async () => {
			const user = userEvent.setup();
			render(<PlansPanel {...panelProps([completedPlan()], null)} />);
			const toggle = screen.getByRole("button", { name: /COMPLETED/ });
			expect(toggle).toHaveAttribute("aria-expanded", "false");
			expect(toggle).toHaveAttribute("aria-controls", "sect-completed");
			expect(toggle).toHaveAttribute("title", "Expand COMPLETED");
			expect(screen.queryByText("Done")).toBeNull();
			await user.click(toggle);
			expect(toggle).toHaveAttribute("aria-expanded", "true");
			expect(toggle).toHaveAttribute("title", "Collapse COMPLETED");
			expect(screen.getByText("Done")).toBeInTheDocument();
			await user.click(toggle);
			expect(toggle).toHaveAttribute("aria-expanded", "false");
			expect(screen.queryByText("Done")).toBeNull();
		});

		test("toggle works with keyboard", async () => {
			const user = userEvent.setup();
			render(<PlansPanel {...panelProps([cancelledPlan()], null)} />);
			const toggle = screen.getByRole("button", { name: /CANCELLED/ });
			expect(toggle).toHaveAttribute("aria-expanded", "false");
			toggle.focus();
			await user.keyboard("{Enter}");
			expect(toggle).toHaveAttribute("aria-expanded", "true");
			expect(screen.getByText("Gone")).toBeInTheDocument();
			await user.keyboard(" ");
			expect(toggle).toHaveAttribute("aria-expanded", "false");
			expect(screen.queryByText("Gone")).toBeNull();
		});

		test("headers carry no chevron and show a count", () => {
			render(
				<PlansPanel
					{...panelProps([completedPlan(), cancelledPlan()], null)}
				/>,
			);
			const completed = screen.getByRole("button", { name: /COMPLETED/ });
			expect(completed.textContent).toBe("COMPLETED1");
			expect(within(completed).getByText("1").className).toBe("count");
			const cancelled = screen.getByRole("button", { name: /CANCELLED/ });
			expect(cancelled.textContent).toBe("CANCELLED1");
			expect(within(cancelled).getByText("1").className).toBe("count");
		});

		test("selecting a finished plan auto-expands its section", () => {
			const done = completedPlan();
			const gone = cancelledPlan();
			const { rerender } = render(
				<PlansPanel {...panelProps([done, gone], null)} />,
			);
			expect(screen.queryByText("Done")).toBeNull();
			expect(screen.queryByText("Gone")).toBeNull();
			rerender(
				<PlansPanel
					{...panelProps([done, gone], { plan: done.name, role: "executing" })}
				/>,
			);
			expect(screen.getByText("Done")).toBeInTheDocument();
			expect(screen.queryByText("Gone")).toBeNull();
			expect(screen.getByRole("button", { name: /COMPLETED/ })).toHaveAttribute(
				"aria-expanded",
				"true",
			);
			expect(screen.getByRole("button", { name: /CANCELLED/ })).toHaveAttribute(
				"aria-expanded",
				"false",
			);
			rerender(
				<PlansPanel
					{...panelProps([done, gone], { plan: gone.name, role: "executing" })}
				/>,
			);
			expect(screen.queryByText("Done")).toBeNull();
			expect(screen.getByText("Gone")).toBeInTheDocument();
		});

		test("active phase headers stay plain", () => {
			render(<PlansPanel {...panelProps([scopingPlan()], null)} />);
			for (const name of [
				"SCOPING",
				"EXECUTING",
				"QUEUED",
				"REBASING",
				"EVERGREENING",
			]) {
				expect(screen.queryByRole("button", { name })).toBeNull();
				expect(screen.getByText(name)).toBeInTheDocument();
			}
			expect(
				screen.getByRole("button", { name: /COMPLETED/ }),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: /CANCELLED/ }),
			).toBeInTheDocument();
		});
	});

	describe("headers", () => {
		test("shows titles with an Untitled fallback", () => {
			render(
				<PlansPanel
					{...panelProps([
						testEntryWith("a", "scoping", "Shiny", true, [
							testStatus("scoping"),
						]),
						testEntryWith("b", "scoping", "Untitled", false, [
							testStatus("scoping"),
						]),
					])}
				/>,
			);
			expect(screen.getByText("Shiny")).toBeInTheDocument();
			expect(screen.getByText("Untitled")).toBeInTheDocument();
		});

		test("names the title, phase, and target role", () => {
			render(<PlansPanel {...panelProps([executingPlan()], null)} />);
			expect(
				screen.getByRole("button", {
					name: "Shiny, executing, opens Executing",
				}),
			).toBeInTheDocument();
		});

		test("selects the latest role", async () => {
			const user = userEvent.setup();
			for (const [plan, role, name] of [
				[scopingPlan(), "scoping", /opens scoping$/i],
				[executingPlan(), "executing", /executing, opens Executing$/i],
				[
					evergreeningPlan(),
					"evergreening",
					/evergreening, opens Evergreening$/i,
				],
				[rebasingPlan(), "rebasing", /opens rebasing$/i],
			] as const) {
				const props = panelProps([plan], null);
				const { unmount } = render(<PlansPanel {...props} />);
				await user.click(screen.getByRole("button", { name }));
				expect(props.onSelect).toHaveBeenCalledWith({
					plan: plan.name,
					role,
				});
				unmount();
			}
		});

		test("keeps plain styling once selected", () => {
			const plan = executingPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			expect(header.className).toBe("plan-name");
		});

		test("headers expose a single options trigger instead of buttons", () => {
			const plan = scopingPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "scoping" })}
				/>,
			);
			const group = planGroup("Parallel sessions, scoping, opens Scoping");
			expect(
				within(group).getByRole("button", {
					name: "Plan options for Parallel sessions",
				}).textContent,
			).toBe("...");
			expect(group.querySelector(".sbtn.execute")).toBeNull();
			expect(group.querySelector(".sbtn.mode")).toBeNull();
			expect(group.querySelector(".sbtn.cancel")).toBeNull();
			expect(
				within(group).queryByRole("menuitem", { name: "Execute" }),
			).toBeNull();
		});

		test("scoping menus hold evergreen, execute, and cancel", async () => {
			const plan = scopingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "scoping",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Parallel sessions");
			const menu = menuOf("Parallel sessions");
			const rows = within(menu)
				.getAllByRole("menuitemcheckbox")
				.map((row) => row.textContent);
			expect(rows).toEqual(["[x]Evergreen"]);
			expect(
				within(menu).getByRole("menuitem", { name: "Execute" }),
			).toBeInTheDocument();
			expect(
				within(menu).getByRole("menuitem", { name: "Cancel" }),
			).toBeInTheDocument();
			expect(
				within(menu).queryByRole("menuitemcheckbox", {
					name: "Auto-advance",
				}),
			).toBeNull();
		});

		test("executing menus hold auto-advance, evergreen, and cancel", async () => {
			const plan = executingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Shiny");
			const menu = menuOf("Shiny");
			expect(
				within(menu).getByRole("menuitemcheckbox", { name: "Auto-advance" }),
			).toBeInTheDocument();
			expect(
				within(menu).getByRole("menuitemcheckbox", { name: "Evergreen" }),
			).toBeInTheDocument();
			expect(
				within(menu).getByRole("menuitem", { name: "Cancel" }),
			).toBeInTheDocument();
			expect(
				within(menu).queryByRole("menuitem", { name: "Execute" }),
			).toBeNull();
		});

		test("evergreening skips the evergreen row while rebasing keeps it", async () => {
			const user = userEvent.setup();
			const evergreening = evergreeningPlan();
			const rebasing = rebasingPlan();
			for (const [plan, role, showsEvergreen] of [
				[evergreening, "evergreening", false],
				[rebasing, "rebasing", true],
			] as const) {
				const props = panelProps([plan], {
					plan: plan.name,
					role,
				});
				const { unmount } = render(<PlansPanel {...props} />);
				await openMenu(user, "Shiny");
				const menu = menuOf("Shiny");
				expect(
					within(menu).getByRole("menuitemcheckbox", {
						name: "Auto-advance",
					}),
				).toBeInTheDocument();
				if (showsEvergreen) {
					expect(
						within(menu).getByRole("menuitemcheckbox", {
							name: "Evergreen",
						}),
					).toBeInTheDocument();
				} else {
					expect(
						within(menu).queryByRole("menuitemcheckbox", {
							name: "Evergreen",
						}),
					).toBeNull();
				}
				expect(
					within(menu).getByRole("menuitem", { name: "Cancel" }),
				).toBeInTheDocument();
				unmount();
			}
		});

		test("queued menus keep the evergreen row", async () => {
			const user = userEvent.setup();
			const plan = testEntryWith("queued-1", "queued", "Queued", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]);
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			render(<PlansPanel {...props} />);
			await openMenu(user, "Queued");
			const menu = menuOf("Queued");
			expect(
				within(menu).getByRole("menuitemcheckbox", { name: "Evergreen" }),
			).toBeInTheDocument();
			expect(
				within(menu).getByRole("menuitem", { name: "Cancel" }),
			).toBeInTheDocument();
		});

		test("execute stays disabled without plan.md", async () => {
			const user = userEvent.setup();
			render(
				<PlansPanel
					{...panelProps(
						[
							testEntryWith("bare", "scoping", "Bare", false, [
								testStatus("scoping"),
							]),
						],
						{ plan: "bare", role: "scoping" },
					)}
				/>,
			);
			await openMenu(user, "Bare");
			const execute = within(menuOf("Bare")).getByRole("menuitem", {
				name: "Execute",
			});
			expect(execute).toBeDisabled();
			expect(execute).toHaveAttribute(
				"title",
				"Plan must be written before execution",
			);
		});

		test("toggles keep the menu open while actions close it", async () => {
			const plan = executingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Shiny");
			await user.click(
				screen.getByRole("menuitemcheckbox", { name: "Auto-advance" }),
			);
			expect(props.onSetMode).toHaveBeenCalledWith(plan.name, true);
			expect(
				within(menuOf("Shiny")).getByRole("menuitemcheckbox", {
					name: "Evergreen",
				}),
			).toBeInTheDocument();
			await user.click(
				screen.getByRole("menuitemcheckbox", { name: "Evergreen" }),
			);
			expect(props.onSetEvergreen).toHaveBeenCalledWith(plan.name, false);
			expect(
				within(menuOf("Shiny")).getByRole("menuitem", { name: "Cancel" }),
			).toBeInTheDocument();
			await user.click(screen.getByRole("menuitem", { name: "Cancel" }));
			expect(props.onCancel).toHaveBeenCalledWith({
				plan: plan.name,
				role: "executing",
			});
			expect(
				planGroup("Shiny, executing, opens Executing").querySelector(".pdrop"),
			).toBeNull();
		});

		test("toggling auto-advance back calls back with the plan", async () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[testStatus("scoping"), testStatus("executing")],
				true,
			);
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Shiny");
			const toggle = screen.getByRole("menuitemcheckbox", {
				name: "Auto-advance",
			});
			expect(toggle.textContent).toBe("[ ]Auto-advance");
			await user.click(toggle);
			expect(props.onSetMode).toHaveBeenCalledWith(plan.name, false);
		});

		test("evergreen marks follow intent", async () => {
			const user = userEvent.setup();
			const on = testEntryWith(
				"on",
				"executing",
				"On",
				true,
				[testStatus("scoping"), testStatus("executing")],
				false,
				true,
			);
			const off = testEntryWith(
				"off",
				"executing",
				"Off",
				true,
				[testStatus("scoping"), testStatus("executing")],
				false,
				false,
			);
			const props = panelProps([on, off], null);
			render(<PlansPanel {...props} />);
			await openMenu(user, "On");
			expect(
				within(menuOf("On")).getByRole("menuitemcheckbox", {
					name: "Evergreen",
				}).textContent,
			).toBe("[x]Evergreen");
			await user.click(
				screen.getByRole("button", { name: "Plan options for On" }),
			);
			await openMenu(user, "Off");
			const toggle = within(menuOf("Off")).getByRole("menuitemcheckbox", {
				name: "Evergreen",
			});
			expect(toggle.textContent).toBe("[ ]Evergreen");
			await user.click(toggle);
			expect(props.onSetEvergreen).toHaveBeenCalledWith("off", true);
		});

		test("menus stay per-row", async () => {
			const props = panelProps([scopingPlan(), executingPlan()], null);
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Parallel sessions");
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).not.toBeNull();
			expect(
				planGroup("Shiny, executing, opens Executing").querySelector(".pdrop"),
			).toBeNull();
			await user.click(
				screen.getByRole("menuitemcheckbox", { name: "Evergreen" }),
			);
			expect(props.onSetEvergreen).toHaveBeenCalledWith(
				scopingPlan().name,
				false,
			);
			await openMenu(user, "Shiny");
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).toBeNull();
			expect(
				planGroup("Shiny, executing, opens Executing").querySelector(".pdrop"),
			).not.toBeNull();
			await user.click(
				screen.getByRole("menuitemcheckbox", { name: "Auto-advance" }),
			);
			expect(props.onSetMode).toHaveBeenCalledWith(executingPlan().name, true);
			expect(props.onSetEvergreen).toHaveBeenCalledTimes(1);
		});

		test("escape closes the menu", async () => {
			const user = userEvent.setup();
			render(
				<PlansPanel
					{...panelProps([scopingPlan()], {
						plan: scopingPlan().name,
						role: "scoping",
					})}
				/>,
			);
			await openMenu(user, "Parallel sessions");
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).not.toBeNull();
			await user.keyboard("{Escape}");
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).toBeNull();
		});

		test("outside clicks close the menu", async () => {
			const user = userEvent.setup();
			render(
				<PlansPanel {...panelProps([scopingPlan(), executingPlan()], null)} />,
			);
			await openMenu(user, "Parallel sessions");
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).not.toBeNull();
			await user.click(
				screen.getByRole("button", {
					name: "Shiny, executing, opens Executing",
				}),
			);
			expect(
				planGroupFor("Parallel sessions").querySelector(".pdrop"),
			).toBeNull();
		});

		test("executing from the menu uses the scoping session", async () => {
			const plan = scopingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "scoping",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Parallel sessions");
			await user.click(screen.getByRole("menuitem", { name: "Execute" }));
			expect(props.onExecute).toHaveBeenCalledWith({
				plan: plan.name,
				role: "scoping",
			});
			expect(props.onSetMode).not.toHaveBeenCalled();
		});

		test("cancelling from the menu uses the latest role", async () => {
			const plan = executingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Shiny");
			await user.click(screen.getByRole("menuitem", { name: "Cancel" }));
			expect(props.onCancel).toHaveBeenCalledWith({
				plan: plan.name,
				role: "executing",
			});
		});

		test("finished plans show no header controls", () => {
			render(
				<PlansPanel
					{...panelProps(
						[
							testEntryWith("done", "completed", "Done", true, [
								testStatus("scoping"),
								testStatus("executing"),
							]),
						],
						{ plan: "done", role: "executing" },
					)}
				/>,
			);
			expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
			expect(screen.queryByRole("button", { name: /Cancel Done/ })).toBeNull();
		});

		test("partial headers show an ETA and a green bar", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						working: true,
						progress: { done: 2, total: 5, eta_secs: 480, elapsed_secs: 180 },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(within(group).getByText("8m").className).toContain("pmeta");
			expect(within(group).getByText("8m").getAttribute("title")).toBeNull();
			const bar = group.querySelector(".hbar-in") as HTMLElement;
			expect(bar).not.toBeNull();
			expect(bar.className).not.toContain("paused");
			expect(bar.querySelector("i")?.getAttribute("style")).toContain("40%");
		});

		test("empty headers show no ETA and an empty track", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[testStatus("scoping"), testStatus("executing", { working: true })],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(group.querySelector(".pmeta")).toBeNull();
			expect(
				group.querySelector(".hbar-in i")?.getAttribute("style"),
			).toContain("0%");
		});

		test("estimating headers show no ETA and an empty track", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						working: true,
						progress: { done: 0, total: 5, eta_secs: null, elapsed_secs: null },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(group.querySelector(".pmeta")).toBeNull();
			expect(
				group.querySelector(".hbar-in i")?.getAttribute("style"),
			).toContain("0%");
		});

		test("done headers show a full green bar with no ETA", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						progress: { done: 5, total: 5, eta_secs: null, elapsed_secs: null },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(group.querySelector(".pmeta")).toBeNull();
			const bar = group.querySelector(".hbar-in") as HTMLElement;
			expect(bar.className).not.toContain("paused");
			expect(bar.querySelector("i")?.getAttribute("style")).toContain("100%");
		});

		test("waiting headers dim the bar but keep the ETA", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						approval: true,
						progress: { done: 2, total: 5, eta_secs: 480, elapsed_secs: 180 },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, executing, opens Executing",
			});
			const group = header.closest(".plan-group") as HTMLElement;
			expect(within(group).getByText("8m")).toBeInTheDocument();
			expect(group.querySelector(".hbar-in")?.className).toContain("paused");
		});

		test("rebasing partial shows an ETA and a green bar", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.rebasing",
				"rebasing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing"),
					testStatus("rebasing", { working: true }),
				],
				false,
				true,
				["abc plan work", "def more work"],
				{ done: 1, total: 2, eta_secs: 600, elapsed_secs: 180 },
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, rebasing, opens Rebasing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(within(group).getByText("10m").className).toContain("pmeta");
			const bar = group.querySelector(".hbar-in") as HTMLElement;
			expect(bar.className).not.toContain("paused");
			expect(bar.querySelector("i")?.getAttribute("style")).toContain("50%");
		});

		test("rebasing estimating shows no ETA and an empty track", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.rebasing",
				"rebasing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing"),
					testStatus("rebasing", { working: true }),
				],
				false,
				true,
				["abc plan work", "def more work"],
				{ done: 0, total: 2, eta_secs: null, elapsed_secs: null },
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, rebasing, opens Rebasing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(group.querySelector(".pmeta")).toBeNull();
			expect(
				group.querySelector(".hbar-in i")?.getAttribute("style"),
			).toContain("0%");
		});

		test("rebasing ready shows a full green bar with no ETA", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.rebasing",
				"rebasing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing"),
					testStatus("rebasing", { working: true }),
				],
				false,
				true,
				["abc plan work", "def more work"],
				{ done: 2, total: 2, eta_secs: null, elapsed_secs: null },
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const header = screen.getByRole("button", {
				name: "Shiny, rebasing, opens Rebasing",
			});
			expect(header).toHaveAttribute("data-full", "Shiny");
			const group = header.closest(".plan-group") as HTMLElement;
			expect(group.querySelector(".pmeta")).toBeNull();
			const bar = group.querySelector(".hbar-in") as HTMLElement;
			expect(bar.className).not.toContain("paused");
			expect(bar.querySelector("i")?.getAttribute("style")).toContain("100%");
		});
	});

	describe("expansion", () => {
		test("collapsed plans expose only their header", () => {
			render(<PlansPanel {...panelProps([executingPlan()], null)} />);
			expect(screen.getByText("Shiny")).toBeInTheDocument();
			expect(screen.queryByText("Scoping")).toBeNull();
			expect(screen.queryByText("Executing")).toBeNull();
		});

		test("expanded executing plans list both sessions", () => {
			const plan = executingPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			expect(screen.getByText("Scoping")).toBeInTheDocument();
			expect(screen.getByText("Executing")).toBeInTheDocument();
		});

		test("expanded rebasing plans list three sessions without buttons", () => {
			const plan = rebasingPlan();
			const { container } = render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "rebasing" })}
				/>,
			);
			expect(screen.getByText("Scoping")).toBeInTheDocument();
			expect(screen.getByText("Executing")).toBeInTheDocument();
			expect(screen.getByText("Rebasing")).toBeInTheDocument();
			expect(screen.queryByText("Evergreening")).toBeNull();
			expect(container.querySelectorAll(".sbody .sbtn").length).toBe(0);
		});

		test("expanded evergreening plans list four sessions", () => {
			const plan = evergreeningPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "evergreening" })}
				/>,
			);
			expect(screen.getByText("Scoping")).toBeInTheDocument();
			expect(screen.getByText("Executing")).toBeInTheDocument();
			expect(screen.getByText("Rebasing")).toBeInTheDocument();
			expect(screen.getByText("Evergreening")).toBeInTheDocument();
		});

		test("shows session rows only on the expanded plan", () => {
			const active = executingPlan();
			const { container } = render(
				<PlansPanel
					{...panelProps([scopingPlan(), active], {
						plan: active.name,
						role: "executing",
					})}
				/>,
			);
			expect(container.querySelectorAll(".sbtn").length).toBeGreaterThan(0);
			expect(
				within(
					planGroup("Parallel sessions, scoping, opens Scoping"),
				).queryByText("Scoping"),
			).toBeNull();
			expect(
				within(
					planGroup("Parallel sessions, scoping, opens Scoping"),
				).getByRole("button", {
					name: "Plan options for Parallel sessions",
				}),
			).toBeInTheDocument();
		});

		test("keeps collapsed attention while viewing another plan", () => {
			const idle = testEntryWith("idle", "scoping", "Idle", true, [
				testStatus("scoping"),
			]);
			const active = executingPlan();
			const { container } = render(
				<PlansPanel
					{...panelProps([idle, active], {
						plan: active.name,
						role: "executing",
					})}
				/>,
			);
			expect(screen.getByText("Idle")).toBeInTheDocument();
			expect(
				planGroup("Idle, scoping, opens Scoping").querySelector(".mk-idle"),
			).not.toBeNull();
			expect(container.querySelectorAll(".mk-idle").length).toBeGreaterThan(0);
		});
	});

	describe("attention", () => {
		test("shows only plans waiting on the user", async () => {
			const user = userEvent.setup();
			const { container } = render(
				<PlansPanel
					{...panelProps([
						testEntryWith("idle", "scoping", "Idle", true, [
							testStatus("scoping"),
						]),
						testEntryWith("wait", "scoping", "Wait", true, [
							testStatus("scoping", { approval: true }),
						]),
						testEntryWith("broke", "scoping", "Broke", true, [
							testStatus("scoping", { failed: true }),
						]),
						testEntryWith("run", "scoping", "Run", true, [
							testStatus("scoping", { working: true }),
						]),
						testEntryWith("done", "completed", "Done", true, [
							testStatus("scoping"),
							testStatus("executing"),
						]),
					])}
				/>,
			);
			await user.click(screen.getByRole("button", { name: /COMPLETED/ }));
			expect(container.querySelector(".mk-idle")).not.toBeNull();
			expect(container.querySelector(".mk-approval")).not.toBeNull();
			expect(container.querySelector(".mk-failed")).not.toBeNull();
			expect(
				container.querySelectorAll(".mk-idle, .mk-approval, .mk-failed").length,
			).toBe(3);
			expect(container.querySelectorAll(".mk").length).toBe(3);
			for (const title of ["Run", "Done"]) {
				const group = planGroupFor(title);
				expect(group.className).toContain("quiet");
				expect(group.querySelector(".mgutter")).not.toBeNull();
				expect(group.querySelector(".mk")).toBeNull();
			}
			for (const title of ["Idle", "Wait", "Broke"]) {
				expect(planGroupFor(title).querySelector(".mk")).not.toBeNull();
			}
		});

		test("names the cause on markers", () => {
			const { container } = render(
				<PlansPanel
					{...panelProps([
						testEntryWith("idle", "scoping", "Idle", true, [
							testStatus("scoping"),
						]),
						testEntryWith("wait", "scoping", "Wait", true, [
							testStatus("scoping", { approval: true }),
						]),
						testEntryWith("broke", "scoping", "Broke", true, [
							testStatus("scoping", { failed: true }),
						]),
					])}
				/>,
			);
			const tips = [
				...container.querySelectorAll(".mk-idle, .mk-approval, .mk-failed"),
			].map((node) => node.getAttribute("title"));
			expect(tips).toEqual([
				"needs input",
				"needs approval",
				"failed, needs a response",
			]);
		});

		test("marks the selected quiet plan white and hides other quiet markers", () => {
			const quiet = testEntryWith("run", "scoping", "Run", true, [
				testStatus("scoping", { working: true }),
			]);
			const idle = testEntryWith("idle", "scoping", "Idle", true, [
				testStatus("scoping"),
			]);
			const calm = testEntryWith("calm", "scoping", "Calm", true, [
				testStatus("scoping", { working: true }),
			]);
			const { container } = render(
				<PlansPanel
					{...panelProps([idle, quiet, calm], { plan: "run", role: "scoping" })}
				/>,
			);
			expect(
				planGroup("Run, scoping, opens Scoping").querySelector(".mk-sel"),
			).not.toBeNull();
			expect(container.querySelector(".mk-sel")).not.toBeNull();
			const calmGroup = planGroup("Calm, scoping, opens Scoping");
			expect(calmGroup.querySelector(".mk")).toBeNull();
			expect(calmGroup.className).toContain("quiet");
			expect(calmGroup.querySelector(".mgutter")).not.toBeNull();
			expect(
				planGroup("Idle, scoping, opens Scoping").querySelector(".mk-idle"),
			).not.toBeNull();
		});

		test("sweeps attention names with a sheen", () => {
			render(
				<PlansPanel
					{...panelProps([
						testEntryWith("idle", "scoping", "Idle", true, [
							testStatus("scoping"),
						]),
						testEntryWith("run", "scoping", "Run", true, [
							testStatus("scoping", { working: true }),
						]),
					])}
				/>,
			);
			expect(
				planGroup("Idle, scoping, opens Scoping").querySelector(
					".ptitle.sheen-idle",
				),
			).not.toBeNull();
			expect(
				planGroup("Run, scoping, opens Scoping").querySelector(".ptitle")
					?.className,
			).toBe("ptitle");
		});
	});

	describe("session rows", () => {
		test("rows select without offering step buttons", () => {
			const plan = executingPlan();
			const { container } = render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			expect(screen.getByText("Scoping")).toBeInTheDocument();
			expect(screen.getByText("Executing")).toBeInTheDocument();
			expect(container.querySelectorAll(".sbody .sbtn").length).toBe(0);
			expect(
				screen.queryByRole("button", { name: /Land|Start rebasing/i }),
			).toBeNull();
		});

		test("cost breakdown appears in the menu when spend is known", async () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping", { spend: { cost: 1.24, ctx_pct: 0 } }),
					testStatus("executing", { spend: { cost: 1.22, ctx_pct: 0 } }),
				],
			);
			const user = userEvent.setup();
			const { container } = render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			expect(container.querySelector(".sess-tip")).toBeNull();
			expect(screen.queryByText(/\$/)).toBeNull();
			await openMenu(user, "Shiny");
			const menu = menuOf("Shiny");
			expect(within(menu).getByText("Total cost")).toBeInTheDocument();
			expect(within(menu).getByText("$2.46")).toBeInTheDocument();
			expect(within(menu).getByText("Scoping")).toBeInTheDocument();
			expect(within(menu).getByText("$1.24")).toBeInTheDocument();
			expect(within(menu).getByText("Executing")).toBeInTheDocument();
			expect(within(menu).getByText("$1.22")).toBeInTheDocument();
		});

		test("cost breakdown is absent when all costs are unknown", async () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping", { spend: { cost: null, ctx_pct: null } }),
					testStatus("executing", { spend: { cost: null, ctx_pct: null } }),
				],
			);
			const user = userEvent.setup();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			await openMenu(user, "Shiny");
			const menu = menuOf("Shiny");
			expect(within(menu).queryByText("Total cost")).toBeNull();
			expect(within(menu).queryByText(/\$/)).toBeNull();
		});

		test("headers and rows show no amounts", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping", { spend: { cost: 1.24, ctx_pct: 38.4 } }),
					testStatus("executing", {
						live: true,
						spend: { cost: 1.24, ctx_pct: 38.4 },
					}),
				],
			);
			const { container } = render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			expect(container.querySelector(".sess-tip")).toBeNull();
			expect(screen.queryByText(/\$/)).toBeNull();
			expect(screen.queryByText(/context/)).toBeNull();
		});

		test("completed plans hold just the breakdown when known", async () => {
			const plan = testEntryWith("done", "completed", "Done", true, [
				testStatus("scoping", { spend: { cost: 0.31, ctx_pct: 0 } }),
				testStatus("executing", { spend: { cost: 0.53, ctx_pct: 0 } }),
			]);
			const user = userEvent.setup();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			await openMenu(user, "Done");
			const menu = menuOf("Done");
			expect(within(menu).getByText("Total cost")).toBeInTheDocument();
			expect(within(menu).getByText("$0.84")).toBeInTheDocument();
			expect(
				within(menu).queryByRole("menuitem", { name: "Cancel" }),
			).toBeNull();
			expect(within(menu).queryByRole("menuitemcheckbox")).toBeNull();
		});

		test("completed plans keep the menu with no cost recorded", async () => {
			const plan = testEntryWith("done", "completed", "Done", true, [
				testStatus("scoping", { spend: { cost: null, ctx_pct: null } }),
				testStatus("executing", { spend: { cost: null, ctx_pct: null } }),
			]);
			const user = userEvent.setup();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			await openMenu(user, "Done");
			const menu = menuOf("Done");
			expect(within(menu).getByText("No cost recorded")).toBeInTheDocument();
			expect(
				within(menu).queryByRole("menuitem", { name: "Cancel" }),
			).toBeNull();
		});

		test("finished plans have no buttons", () => {
			const { container } = render(
				<PlansPanel
					{...panelProps(
						[
							testEntryWith("done", "completed", "Done", true, [
								testStatus("scoping"),
								testStatus("executing"),
							]),
						],
						{ plan: "done", role: "executing" },
					)}
				/>,
			);
			expect(
				planGroup("Done, completed, opens Executing").querySelectorAll(".sbtn")
					.length,
			).toBe(0);
			expect(container.querySelectorAll(".sbtn").length).toBe(1);
		});
	});

	describe("actions", () => {
		test("menu cancel calls back with the latest session", async () => {
			const plan = executingPlan();
			const props = panelProps([plan], {
				plan: plan.name,
				role: "executing",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await openMenu(user, "Shiny");
			await user.click(screen.getByRole("menuitem", { name: "Cancel" }));
			expect(props.onCancel).toHaveBeenCalledWith({
				plan: plan.name,
				role: "executing",
			});
			expect(props.onSetMode).not.toHaveBeenCalled();
		});

		test("selecting a row marks it selected", async () => {
			const active = executingPlan();
			const props = panelProps([scopingPlan(), active], {
				plan: active.name,
				role: "scoping",
			});
			const user = userEvent.setup();
			render(<PlansPanel {...props} />);
			await user.click(screen.getByRole("button", { name: "Shiny Executing" }));
			expect(props.onSelect).toHaveBeenCalledWith({
				plan: active.name,
				role: "executing",
			});
		});

		test("action buttons carry no tooltips", () => {
			const active = executingPlan();
			const { container } = render(
				<PlansPanel
					{...panelProps([scopingPlan(), active], {
						plan: active.name,
						role: "executing",
					})}
				/>,
			);
			for (const button of container.querySelectorAll(".sbtn")) {
				expect(button.getAttribute("title")).toBeNull();
				expect(button.textContent).toBe("+");
			}
		});
	});

	describe("bar", () => {
		test("executing headers render a gutter and bar track", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						working: true,
						progress: { done: 2, total: 5, eta_secs: 480, elapsed_secs: 180 },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const group = planGroup("Shiny, executing, opens Executing");
			expect(group.querySelector(".bgutter")).not.toBeNull();
			expect(group.querySelector(".bgutter + .hbar-cell")).not.toBeNull();
			expect(
				group.querySelector(".bgutter + .hbar-cell .hbar-in"),
			).not.toBeNull();
		});

		test("bar hover reveals elapsed and remaining for executing plans", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						working: true,
						progress: { done: 2, total: 5, eta_secs: 300, elapsed_secs: 180 },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const group = planGroup("Shiny, executing, opens Executing");
			const tip = group.querySelector(".hbar-tip");
			expect(tip).not.toBeNull();
			expect(tip?.textContent).toBe("3m elapsed \u00b7 5m left");
		});

		test("bar hover reveals elapsed and remaining for rebasing plans", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.rebasing",
				"rebasing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing"),
					testStatus("rebasing", { working: true }),
				],
				false,
				true,
				["abc plan work", "def more work"],
				{ done: 1, total: 2, eta_secs: 720, elapsed_secs: 420 },
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const group = planGroup("Shiny, rebasing, opens Rebasing");
			const tip = group.querySelector(".hbar-tip");
			expect(tip).not.toBeNull();
			expect(tip?.textContent).toBe("7m elapsed \u00b7 12m left");
		});

		test("no bar means no hover tip", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59",
				"scoping",
				"Shiny",
				true,
				[testStatus("scoping")],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const group = planGroup("Shiny, scoping, opens Scoping");
			expect(group.querySelector(".hbar-cell")).toBeNull();
			expect(group.querySelector(".hbar-tip")).toBeNull();
		});

		test("bar without known times renders no hover tip", () => {
			const plan = testEntryWith(
				"2026-09-25.10-54-59.slug",
				"executing",
				"Shiny",
				true,
				[
					testStatus("scoping"),
					testStatus("executing", {
						working: true,
						progress: { done: 2, total: 5, eta_secs: null, elapsed_secs: null },
					}),
				],
			);
			render(<PlansPanel {...panelProps([plan], null)} />);
			const group = planGroup("Shiny, executing, opens Executing");
			expect(group.querySelector(".hbar-cell")).not.toBeNull();
			expect(group.querySelector(".hbar-tip")).toBeNull();
		});
	});

	describe("tree", () => {
		test("draws a gutter per session with a capped spine", () => {
			const plan = executingPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "executing" })}
				/>,
			);
			const group = planGroup("Shiny, executing, opens Executing");
			expect(group.querySelectorAll(".ngutter").length).toBe(2);
			expect(group.querySelectorAll(".mgutter").length).toBe(1);
			const gutters = group.querySelectorAll(".ngutter");
			expect(gutters.item(0)?.className).not.toContain("last");
			expect(gutters.item(1)?.className).toContain("last");
		});

		test("caps a single session spine", () => {
			const plan = scopingPlan();
			render(
				<PlansPanel
					{...panelProps([plan], { plan: plan.name, role: "scoping" })}
				/>,
			);
			const group = planGroup("Parallel sessions, scoping, opens Scoping");
			expect(group.querySelectorAll(".mgutter").length).toBe(1);
			expect(group.querySelectorAll(".ngutter").length).toBe(1);
			expect(group.querySelector(".ngutter.single")).not.toBeNull();
		});

		test("colors the open path when the open session causes it", () => {
			const plan = testEntryWith("idle", "scoping", "Idle", true, [
				testStatus("scoping"),
			]);
			render(
				<PlansPanel
					{...panelProps([plan], { plan: "idle", role: "scoping" })}
				/>,
			);
			const group = planGroup("Idle, scoping, opens Scoping");
			expect(group.querySelector(".mgutter .v.c-idle")).not.toBeNull();
			expect(group.querySelector(".ngutter .v.c-idle")).not.toBeNull();
			expect(group.querySelector(".ngutter .nd.c-idle")).not.toBeNull();
		});

		test("keeps the open path white when another session causes it", () => {
			const plan = testEntryWith("broke", "executing", "Broke", true, [
				testStatus("scoping"),
				testStatus("executing", { failed: true }),
			]);
			render(
				<PlansPanel
					{...panelProps([plan], { plan: "broke", role: "scoping" })}
				/>,
			);
			const group = planGroup("Broke, executing, opens Executing");
			expect(group.querySelector(".mk-failed")).not.toBeNull();
			expect(group.querySelector(".mgutter .v.c-sel")).not.toBeNull();
			expect(group.querySelector(".ngutter .nd.sel")).not.toBeNull();
			expect(group.querySelector(".ngutter .nd.c-failed")).toBeNull();
		});

		test("keeps the open path white for quiet plans with a white marker", () => {
			const plan = testEntryWith("run", "scoping", "Run", true, [
				testStatus("scoping", { working: true }),
			]);
			render(
				<PlansPanel
					{...panelProps([plan], { plan: "run", role: "scoping" })}
				/>,
			);
			const group = planGroup("Run, scoping, opens Scoping");
			expect(group.querySelector(".mk-sel")).not.toBeNull();
			expect(group.querySelector(".mgutter .v.c-sel")).not.toBeNull();
			expect(group.querySelector(".ngutter .nd.sel")).not.toBeNull();
		});

		test("keeps an empty gutter for quiet collapsed plans", () => {
			const quiet = testEntryWith("run", "scoping", "Run", true, [
				testStatus("scoping", { working: true }),
			]);
			render(<PlansPanel {...panelProps([quiet], null)} />);
			const group = planGroup("Run, scoping, opens Scoping");
			expect(group.querySelectorAll(".mgutter").length).toBe(1);
			expect(group.querySelector(".mk")).toBeNull();
			expect(group.className).toContain("quiet");
		});
	});
});
