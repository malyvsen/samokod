import type { CompletionView } from "../bindings";
import { collectText } from "./editableText";

/// Leading-slash token ending at the caret: the slash plus its query.
/// Only a first-non-space slash counts; anything else is plain text.
export interface GhostToken {
	query: string;
	slashAt: number;
}

/// Token ending at `offset` in `text`, or null when the caret is not on a
/// leading slash. Mid-text slashes and `@` mentions never complete: the
/// server only acts on a leading slash. Pure.
export function caretToken(text: string, offset: number): GhostToken | null {
	const safe = Math.max(0, Math.min(offset, text.length));
	const before = text.slice(0, safe);
	const match = /(^|\s)(\/)([\w-]*)$/.exec(before);
	if (match === null) return null;
	const slashAt = (match.index ?? 0) + (match[1] ?? "").length;
	if (!/^\s*$/.test(before.slice(0, slashAt))) return null;
	return { query: match[3] ?? "", slashAt };
}

/// Best completion for a token: the first entry with the query as a
/// prefix. An exact full name leaves nothing to complete. Pure.
export function topMatch(
	token: GhostToken | null,
	entries: CompletionView[],
): CompletionView | null {
	if (token === null) return null;
	const found = entries.find(
		(entry) => entry.name.startsWith(token.query) && entry.name !== token.query,
	);
	if (found !== undefined) return found;
	if (entries.some((entry) => entry.name === token.query)) return null;
	return null;
}

/// Rewrite shape for accepting a completion: the token replaced in place
/// as `/name `, everything else untouched, with the caret right after the
/// inserted completion. Pure.
export function acceptToken(
	text: string,
	token: GhostToken,
	name: string,
): { text: string; caret: number } {
	const after = text.slice(token.slashAt + 1 + token.query.length);
	const inserted = `/${name} `;
	return {
		text: text.slice(0, token.slashAt) + inserted + after.replace(/^\s?/, ""),
		caret: token.slashAt + inserted.length,
	};
}

/// Typed text of a compose box minus the ghost node: the ghost is
/// display-only and must never leak into matching, committing, or
/// sending. Untrimmed so caret offsets stay exact; callers trim for
/// send-path reads.
export function ghostText(node: HTMLElement): string {
	const clone = node.cloneNode(true) as HTMLElement;
	for (const ghost of clone.querySelectorAll("[data-ghost]")) ghost.remove();
	return collectText(clone);
}

/// Caret offset within the typed text (ghost excluded). Null when the
/// caret left the box. Pure DOM read.
function caretOffset(node: HTMLElement): number | null {
	const selection = window.getSelection();
	if (selection === null || selection.rangeCount === 0) return null;
	const range = selection.getRangeAt(0);
	if (!node.contains(range.startContainer)) return null;
	const pre = range.cloneRange();
	pre.selectNodeContents(node);
	pre.setEnd(range.startContainer, range.startOffset);
	return pre.toString().length;
}

function clearGhost(node: HTMLElement): void {
	for (const ghost of node.querySelectorAll("[data-ghost]")) ghost.remove();
}

/// Esc-dismissed boxes, until their next input. Keyed by node so parent
/// re-renders never resurrect a dismissed ghost.
const dismissedByNode = new WeakMap<HTMLElement, boolean>();

/// Paint-only ghost span per the mockup: `contenteditable="false"` plus
/// the `.ghost` class (`user-select: none`, `pointer-events: none`). The
/// caret re-anchors inside the real text node so it keeps rendering.
function paintGhost(
	node: HTMLElement,
	token: GhostToken,
	match: CompletionView,
): void {
	const selection = window.getSelection();
	if (selection === null || selection.rangeCount === 0) return;
	if (!node.contains(selection.getRangeAt(0).startContainer)) return;
	const ghost = document.createElement("span");
	ghost.className = "ghost";
	ghost.setAttribute("data-ghost", "1");
	ghost.setAttribute("contenteditable", "false");
	ghost.textContent = match.name.slice(token.query.length);
	const at = selection.getRangeAt(0).cloneRange();
	at.collapse(true);
	at.insertNode(ghost);
	const previous = ghost.previousSibling;
	const caret = document.createRange();
	if (previous !== null && previous.nodeType === Node.TEXT_NODE) {
		const text = previous as Text;
		caret.setStart(text, text.data.length);
	} else {
		caret.setStartBefore(ghost);
	}
	caret.collapse(true);
	selection.removeAllRanges();
	selection.addRange(caret);
}

function renderGhost(node: HTMLElement, entries: CompletionView[]): void {
	clearGhost(node);
	if (dismissedByNode.get(node) === true) return;
	const offset = caretOffset(node);
	if (offset === null) return;
	const token = caretToken(ghostText(node), offset);
	const match = topMatch(token, entries);
	if (token === null || match === null) return;
	paintGhost(node, token, match);
}

/// Thin DOM glue for the compose boxes, mirroring `attachmentHandlers`.
/// `Tab` accepts, `Enter` clears the ghost so the typed text sends
/// untouched, `Esc` dismisses until the next input, and IME composition
/// never hijacks.
export function ghostHandlers(
	getNode: () => HTMLElement | null,
	entries: CompletionView[],
): {
	onInput: (event?: { nativeEvent?: { isComposing?: boolean } }) => void;
	onKeyDown: (event: {
		key: string;
		preventDefault: () => void;
		nativeEvent: { isComposing: boolean };
	}) => boolean;
} {
	return {
		onInput: (event) => {
			if (event?.nativeEvent?.isComposing === true) return;
			const node = getNode();
			if (node === null) return;
			dismissedByNode.set(node, false);
			renderGhost(node, entries);
		},
		onKeyDown: (event) => {
			if (event.nativeEvent.isComposing) return false;
			const node = getNode();
			if (node === null) return false;
			if (event.key === "Tab") {
				const offset = caretOffset(node);
				if (offset === null) return false;
				const token = caretToken(ghostText(node), offset);
				const match = topMatch(token, entries);
				if (token === null || match === null) return false;
				event.preventDefault();
				dismissedByNode.set(node, false);
				const next = acceptToken(ghostText(node), token, match.name);
				node.textContent = next.text;
				const first = node.firstChild;
				const caret = document.createRange();
				if (first !== null && first.nodeType === Node.TEXT_NODE) {
					const text = first as Text;
					caret.setStart(text, Math.min(next.caret, text.data.length));
				} else {
					caret.selectNodeContents(node);
					caret.collapse(false);
				}
				caret.collapse(true);
				const selection = window.getSelection();
				selection?.removeAllRanges();
				selection?.addRange(caret);
				return true;
			}
			if (event.key === "Escape") {
				if (node.querySelector("[data-ghost]") === null) return false;
				event.preventDefault();
				dismissedByNode.set(node, true);
				clearGhost(node);
				return true;
			}
			if (event.key === "Enter") {
				clearGhost(node);
				return false;
			}
			return false;
		},
	};
}
