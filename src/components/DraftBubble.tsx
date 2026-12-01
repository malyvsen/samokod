import { useCallback, useEffect, useRef } from "react";
import type { CompletionView, SessionKey } from "../bindings";
import { formatContext } from "../spend";
import { attachmentHandlers } from "./attachments";
import {
	applyInitialText,
	insertPlainText,
	shouldCommitEnter,
} from "./editableText";
import { ghostHandlers, ghostText } from "./ghost";

export function DraftBubble({
	initialText,
	placeholder = "Ask for a change…",
	session,
	contextPct,
	completions,
	onSend,
	onEdit,
	onInput,
	onAttachmentError,
}: {
	initialText?: string | undefined;
	placeholder?: string;
	session: SessionKey;
	contextPct: number | null;
	completions: CompletionView[];
	onSend: (text: string) => void;
	onEdit: () => void;
	onInput?: ((text: string) => void) | undefined;
	onAttachmentError: (message: string) => void;
}) {
	const ref = useRef<HTMLDivElement | null>(null);
	const edited = useRef(false);
	const attach = useCallback((node: HTMLDivElement | null) => {
		ref.current = node;
		if (node === null) return;
		node.focus();
	}, []);

	useEffect(() => {
		applyInitialText(ref.current, initialText, edited.current);
	}, [initialText]);

	function send(): void {
		const node = ref.current;
		if (node === null) return;
		const text = ghostText(node).trim();
		if (text === "") return;
		node.textContent = "";
		onSend(text);
	}

	function handleInput(event?: {
		nativeEvent?: { isComposing?: boolean };
	}): void {
		const node = ref.current;
		if (node !== null) {
			edited.current = true;
			onInput?.(ghostText(node).trim());
		}
		onEdit();
		ghost.onInput(event);
	}

	function syncAfterAttachment(): void {
		const node = ref.current;
		edited.current = true;
		if (node !== null) {
			// The insert lands beside a stale ghost, if any: strip it from
			// the synced text and repaint for the new caret.
			onInput?.(ghostText(node).trim());
		}
		onEdit();
		ghost.onInput();
	}

	const pasteDrop = attachmentHandlers(() => ref.current, session, {
		onPlainText: (data) => {
			insertPlainText(data.getData("text/plain"));
			handleInput();
		},
		onInput: syncAfterAttachment,
		onError: onAttachmentError,
	});
	const ghost = ghostHandlers(() => ref.current, completions);

	return (
		<div className="msg user draft">
			<div className="who">
				<span>YOU</span>
				{contextPct === null ? null : (
					<span className="right">
						<span className="ctx-draft">{formatContext(contextPct)}</span>
					</span>
				)}
			</div>
			{/* biome-ignore lint/a11y/useSemanticElements: contenteditable is the design - a textarea cannot size like a sent message without measuring code. */}
			<div
				ref={attach}
				className="edit"
				contentEditable
				tabIndex={0}
				role="textbox"
				aria-label={placeholder}
				data-placeholder={placeholder}
				onInput={(event) => handleInput(event)}
				onKeyDown={(event) => {
					if (ghost.onKeyDown(event)) return;
					if (!shouldCommitEnter(event)) return;
					event.preventDefault();
					send();
				}}
				onPaste={pasteDrop.onPaste}
				onDragOver={pasteDrop.onDragOver}
				onDrop={pasteDrop.onDrop}
			/>
		</div>
	);
}
