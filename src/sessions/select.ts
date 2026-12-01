import type { PlanEntry, SessionKey, TodoView } from "../bindings";
import { isFinishedPhase, latestRole } from "../components/plans/planDisplay";
import type { AgentStatus } from "../types";
import { sessionKeyOf } from "../types";
import type { ChatState } from "./store";

export function selectedChat(
	chats: Record<string, ChatState>,
	selectedKey: SessionKey | null,
): ChatState | null {
	if (selectedKey === null) return null;
	return chats[sessionKeyOf(selectedKey)] ?? null;
}

export function isSessionBusy(chat: ChatState | null): boolean {
	if (chat === null) return false;
	return chat.working || chat.approval || chat.start.kind === "replaying";
}

/// Live turn state for the aurora and queue gating; every start phase maps to idle.
export function agentStatusOf(chat: ChatState | null): AgentStatus {
	if (chat === null) return "idle";
	if (chat.approval) return "approval";
	if (chat.working) return "working";
	if (chat.failed) return "failed";
	return "idle";
}

/// Drain gate for one session: busy (working, approval, replaying) never
/// drains, failed never drains, otherwise idle drains.
export function drainStatusFor(
	chats: Record<string, ChatState>,
	key: SessionKey,
): AgentStatus {
	const chat = selectedChat(chats, key);
	if (isSessionBusy(chat)) return "working";
	return agentStatusOf(chat);
}

export function selectedEntry(
	plans: PlanEntry[],
	selectedKey: SessionKey | null,
): PlanEntry | undefined {
	if (selectedKey === null) return undefined;
	return plans.find((plan) => plan.name === selectedKey.plan);
}

export type SideContent =
	| { kind: "todos"; todos: TodoView[] }
	| {
			kind: "commits";
			commits: string[];
			done: number;
			total: number;
			working: boolean;
	  };

/// Sidebar content for the selected session: commits when the selected
/// session has the rebasing role on a rebasing plan, else todos. Pure.
export function sideContentFor(
	entry: PlanEntry | undefined,
	selectedKey: SessionKey | null,
	todos: TodoView[],
): SideContent {
	if (entry?.phase === "rebasing" && selectedKey?.role === "rebasing") {
		const working =
			entry.sessions.find((session) => session.role === "rebasing")?.working ??
			false;
		const total = entry.rebasing_progress?.total ?? entry.commits.length;
		const done = Math.min(entry.rebasing_progress?.done ?? 0, total);
		return { kind: "commits", commits: entry.commits, done, total, working };
	}
	return { kind: "todos", todos };
}

/// Context percent for the draft bubble corner: the selected session's
/// live spend context, null when nothing is selected or the session is not
/// live. Pure.
export function draftContextFor(
	entry: PlanEntry | undefined,
	selectedKey: SessionKey | null,
): number | null {
	if (selectedKey === null || entry === undefined) return null;
	const status = entry.sessions.find(
		(candidate) => candidate.role === selectedKey.role,
	);
	if (status === undefined || !status.live) return null;
	return status.spend.ctx_pct ?? null;
}

/// Finished plans are read-only: the selection stays on the session, but
/// no input, retry, or config change may run against it.
export function isReadOnly(entry: PlanEntry | undefined): boolean {
	return entry !== undefined && isFinishedPhase(entry.phase);
}

/// Latest role one plan owns, mirroring the header target.
function headerKeyFor(entry: PlanEntry): SessionKey {
	return { plan: entry.name, role: latestRole(entry) };
}

function mostRecentKeyFor(plans: PlanEntry[]): SessionKey | null {
	const first = plans[0];
	if (first === undefined) return null;
	return headerKeyFor(first);
}

function derivesFrom(candidate: string, base: string): boolean {
	return candidate === base || candidate.startsWith(`${base}.`);
}

function viewedEntryFor(
	plans: PlanEntry[],
	plan: string,
): PlanEntry | undefined {
	return (
		plans.find((entry) => entry.name === plan) ??
		plans.find((entry) => derivesFrom(entry.name, plan))
	);
}

/// Repair the viewed selection against a pushed plan list with head-only
/// follow: advance when the viewer was on the previous head and the head
/// moved (same-name phase moves and renames), keep the viewed role when it
/// is still listed but was history, fall back to the new entry head when the
/// viewed role vanished, fall back to most-recent only when no exact or
/// derived entry exists, null only for an empty list. Pure.
export function repairSelection(
	plans: PlanEntry[],
	current: SessionKey | null,
	prevPlans?: PlanEntry[],
): SessionKey | null {
	if (plans.length === 0) return null;
	if (current === null) return mostRecentKeyFor(plans);
	const entry = viewedEntryFor(plans, current.plan);
	if (entry === undefined) return mostRecentKeyFor(plans);
	const head = headerKeyFor(entry);
	if (!entry.sessions.some((status) => status.role === current.role)) {
		return head;
	}
	if (prevPlans !== undefined) {
		const oldEntry = viewedEntryFor(prevPlans, current.plan);
		const oldHead = oldEntry === undefined ? null : latestRole(oldEntry);
		if (
			oldHead !== null &&
			current.role === oldHead &&
			current.role !== head.role
		) {
			return head;
		}
		if (entry.name === current.plan) return current;
		return { plan: entry.name, role: current.role };
	}
	// Legacy path without a previous snapshot (pre-threaded callers and old
	// tests): assume the viewer was on the head so renames and phase moves
	// still advance instead of sticking to a stale role.
	if (current.role !== head.role) return head;
	if (entry.name === current.plan) return current;
	return { plan: entry.name, role: current.role };
}

/// Follow the viewed plan's own rename through an execute/cancel response:
/// honor `selected` when it derives from the acted plan, otherwise resolve
/// the renamed entry from the fresh plan list, falling back to most-recent.
/// Pure.
export function followRename(
	plans: PlanEntry[],
	oldPlan: string,
	selected: SessionKey,
): SessionKey {
	if (derivesFrom(selected.plan, oldPlan)) return selected;
	const renamed = plans.find((entry) => derivesFrom(entry.name, oldPlan));
	if (renamed !== undefined) {
		if (renamed.sessions.some((status) => status.role === selected.role)) {
			return { plan: renamed.name, role: selected.role };
		}
		return headerKeyFor(renamed);
	}
	return mostRecentKeyFor(plans) ?? selected;
}
