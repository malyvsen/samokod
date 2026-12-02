import { act, render, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { userEvent } from "@testing-library/user-event";
import { vi } from "vitest";
import type {
	AppEvent,
	OpenRepoEntry,
	PlanEntry,
	SessionKey,
} from "./bindings";
import { testDefaults, testEntry, testKey } from "./fixtures";

export const api = {
	getPrefs: vi.fn(),
	validateRepo: vi.fn(),
	openRepo: vi.fn(),
	refreshBranch: vi.fn(),
	createPlan: vi.fn(),
	executePlan: vi.fn(),
	cancelPlan: vi.fn(),
	selectPlan: vi.fn(),
	sendPrompt: vi.fn(),
	retryLast: vi.fn(),
	cancelTurn: vi.fn(),
	answerPermission: vi.fn(),
	setGlobalConfigOption: vi.fn(),
	setPlanMode: vi.fn(),
	setPlanEvergreen: vi.fn(),
	saveAttachment: vi.fn(),
	warmSession: vi.fn(),
	loadHistory: vi.fn(),
	planMdText: vi.fn(async () => null as string | null),
	onAppEvent: vi.fn(() => () => {}),
	onToggleSettings: vi.fn(() => () => {}),
	onNewPlan: vi.fn(() => () => {}),
	listOpenRepos: vi.fn(async () => [] as OpenRepoEntry[]),
	takePendingRepo: vi.fn(async () => null as string | null),
	homeDir: vi.fn(async () => null as string | null),
};

export const dialog = {
	open: vi.fn(),
};

type AppEventHandler = (event: AppEvent) => void;

function mockHandlers<T>(
	mockFn: { mock: { calls: unknown[][] } },
	what: string,
): T[] {
	const calls = mockFn.mock.calls as T[][];
	if (calls.length === 0) throw new Error(`no ${what} handler`);
	return calls.map((call) => {
		const handler = call[0];
		if (handler === undefined) throw new Error(`no ${what} handler`);
		return handler;
	});
}

function appEventHandlers(apiMock: typeof api): AppEventHandler[] {
	return mockHandlers<AppEventHandler>(apiMock.onAppEvent, "app event");
}

export function appEventHandler(apiMock: typeof api): AppEventHandler {
	const handlers = appEventHandlers(apiMock);
	const handler = handlers[0];
	if (handler === undefined) throw new Error("no app event handler");
	return handler;
}

export function emitAppEvent(apiMock: typeof api, event: AppEvent): void {
	emitAppEvents(apiMock, [event]);
}

export function emitAppEvents(apiMock: typeof api, events: AppEvent[]): void {
	const handlers = appEventHandlers(apiMock);
	act(() => {
		for (const event of events) {
			for (const handler of handlers) {
				handler(event);
			}
		}
	});
}

export function emitToggleSettings(apiMock: typeof api): void {
	emitMenuSignal(apiMock.onToggleSettings, "toggle-settings");
}

export function emitNewPlan(apiMock: typeof api): void {
	emitMenuSignal(apiMock.onNewPlan, "new-plan");
}

function emitMenuSignal(
	subscribe: { mock: { calls: unknown[][] } },
	what: string,
): void {
	const handlers = mockHandlers<() => void>(subscribe, what);
	act(() => {
		for (const handler of handlers) {
			handler();
		}
	});
}

export function stubAppDefaults(): void {
	api.getPrefs.mockResolvedValue({ recent: [] });
	api.listOpenRepos.mockResolvedValue([]);
	api.validateRepo.mockImplementation(async (path: string) => ({
		root: path,
		branch: "main",
	}));
	api.takePendingRepo.mockResolvedValue(null);
	api.homeDir.mockResolvedValue(null);
	api.warmSession.mockResolvedValue(undefined);
	api.loadHistory.mockResolvedValue(undefined);
	api.planMdText.mockResolvedValue(null);
}

export function stubMatchMedia(): void {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: () => ({
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {},
		}),
	});
}

export async function openChat(
	apiMock: typeof api,
	overrides: {
		plans?: PlanEntry[];
		selected?: SessionKey;
	} = {},
): Promise<UserEvent> {
	if (overrides.plans !== undefined || overrides.selected !== undefined) {
		const plans = overrides.plans ?? [testEntry()];
		apiMock.openRepo.mockResolvedValue({
			repo_root: "/repo",
			branch: "feature",
			plans,
			selected: overrides.selected ?? testKey(plans[0]?.name ?? "a"),
			config_defaults: testDefaults(),
		});
	}
	const { App } = await import("./App");
	const user = userEvent.setup();
	render(<App />);
	await user.click(await screen.findByRole("button", { name: "open" }));
	await screen.findByRole("textbox", { name: "Ask for a change…" });
	return user;
}
