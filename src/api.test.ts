import { beforeEach, describe, expect, test, vi } from "vitest";
import { onAppEvent } from "./api";
import type { AppEvent } from "./bindings";
import { testKey } from "./fixtures";

const listen = vi.hoisted(() => vi.fn());
const windowListen = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
	getCurrentWebviewWindow: () => ({ listen: windowListen }),
}));

type TauriHandler = (event: { payload: AppEvent }) => void;

function flush() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
	listen.mockReset();
	windowListen.mockReset();
});

describe("app events", () => {
	function mockSubscriptions(deferred: boolean) {
		const windowHandlers = new Set<TauriHandler>();
		const globalHandlers = new Set<TauriHandler>();
		const track = (handlers: Set<TauriHandler>, handler: TauriHandler) => {
			handlers.add(handler);
			if (deferred) {
				return new Promise<() => void>((resolve) => {
					queueMicrotask(() => {
						resolve(() => {
							handlers.delete(handler);
						});
					});
				});
			}
			return Promise.resolve(() => {
				handlers.delete(handler);
			});
		};
		windowListen.mockImplementation((_: unknown, handler: TauriHandler) =>
			track(windowHandlers, handler),
		);
		listen.mockImplementation((_: unknown, handler: TauriHandler) =>
			track(globalHandlers, handler),
		);
		return { windowHandlers, globalHandlers };
	}

	test("unlistens when cleanup runs before listen resolves", async () => {
		const stop = vi.fn();
		let resolveWindow!: (stop: () => void) => void;
		let resolveGlobal!: (stop: () => void) => void;
		windowListen.mockReturnValueOnce(
			new Promise<() => void>((resolve) => {
				resolveWindow = resolve;
			}),
		);
		listen.mockReturnValueOnce(
			new Promise<() => void>((resolve) => {
				resolveGlobal = resolve;
			}),
		);

		const cleanup = onAppEvent(() => {});
		cleanup();
		resolveWindow(stop);
		resolveGlobal(stop);
		await flush();

		expect(stop).toHaveBeenCalledTimes(2);
	});

	test("quick resubscribe delivers each chunk once", async () => {
		const { windowHandlers, globalHandlers } = mockSubscriptions(true);
		const seen: string[] = [];
		const handle = (event: AppEvent) => {
			if (event.type === "agent_text") {
				seen.push(event.chunk);
			}
		};

		const first = onAppEvent(handle);
		first();
		const second = onAppEvent(handle);
		await flush();

		expect(windowHandlers.size).toBe(1);
		expect(globalHandlers.size).toBe(1);
		for (const handler of [...windowHandlers]) {
			handler({
				payload: { type: "agent_text", session: testKey(), chunk: "Yes" },
			});
		}
		expect(seen).toEqual(["Yes"]);

		second();
		await flush();
		expect(windowHandlers.size).toBe(0);
		expect(globalHandlers.size).toBe(0);
	});

	test("window subscription takes session events, global takes only the broadcast", async () => {
		const { windowHandlers, globalHandlers } = mockSubscriptions(false);
		const seen: AppEvent[] = [];
		onAppEvent((event) => {
			seen.push(event);
		});
		await flush();

		const turn: AppEvent = { type: "turn_done", session: testKey() };
		const broadcast: AppEvent = { type: "open_repos_changed", repos: [] };
		for (const handler of [...windowHandlers]) {
			handler({ payload: turn });
			handler({ payload: broadcast });
		}
		for (const handler of [...globalHandlers]) {
			handler({ payload: turn });
			handler({ payload: broadcast });
		}
		// Session events arrive once via the window subscription; the
		// broadcast arrives once via the global subscription.
		expect(seen).toEqual([turn, broadcast]);
	});
});
