import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { saveAttachment } from "./api";
import { MAX_BYTES } from "./components/attachments";
import { DraftBubble } from "./components/DraftBubble";
import { ghostText } from "./components/ghost";
import { testKey } from "./fixtures";

vi.mock("./api", () => ({ saveAttachment: vi.fn() }));

beforeEach(() => {
	vi.mocked(saveAttachment).mockReset();
});

function bubble(
	props: {
		onSend?: (text: string) => void;
		initialText?: string;
		onInput?: (text: string) => void;
		onAttachmentError?: (message: string) => void;
		contextPct?: number | null;
		completions?: { name: string; description: string }[];
	} = {},
) {
	const onSend = props.onSend ?? vi.fn();
	render(
		<DraftBubble
			initialText={props.initialText}
			session={testKey()}
			contextPct={props.contextPct ?? null}
			completions={props.completions ?? []}
			onSend={onSend}
			onEdit={vi.fn()}
			onInput={props.onInput}
			onAttachmentError={props.onAttachmentError ?? vi.fn()}
		/>,
	);
	return { area: screen.getByRole("textbox"), onSend };
}

function pngFile(name = "shot.png"): File {
	const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	const file = new File([bytes], name, { type: "image/png" });
	// jsdom File lacks arrayBuffer; the app runs in a real webview where it
	// exists, so polyfill per file in tests only.
	(file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
		async () => bytes.buffer as ArrayBuffer;
	return file;
}

function setCaretAtEnd(area: HTMLElement): void {
	area.focus();
	const range = document.createRange();
	range.selectNodeContents(area);
	range.collapse(false);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

function typeLines(area: HTMLElement, text: string) {
	area.focus();
	area.textContent = text;
	const range = document.createRange();
	range.selectNodeContents(area);
	range.collapse(false);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

function setCaretAtOffset(area: HTMLElement, offset: number): void {
	area.focus();
	const text = area.firstChild;
	if (text === null) throw new Error("no text node");
	const range = document.createRange();
	range.setStart(text, offset);
	range.collapse(true);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

const attachmentPath = ".samokod/plans/scoping/test/attachments/image-1-0.png";

function pasteFiles(area: HTMLElement, files: File[]): void {
	fireEvent.paste(area, {
		clipboardData: {
			getData: () => "",
			files,
			items: [],
		},
	});
}

function pasteImage(area: HTMLElement): void {
	vi.mocked(saveAttachment).mockResolvedValue(attachmentPath);
	pasteFiles(area, [pngFile()]);
}

describe("draft bubble", () => {
	test("autofocuses on mount", () => {
		const { area } = bubble();
		expect(document.activeElement).toBe(area);
	});

	test("Enter sends and clears", () => {
		const { area, onSend } = bubble();
		typeLines(area, "hello");
		fireEvent.keyDown(area, { key: "Enter" });
		expect(onSend).toHaveBeenCalledWith("hello");
		expect(area.textContent).toBe("");
	});

	test("Shift+Enter does not send", () => {
		const { area, onSend } = bubble();
		typeLines(area, "hello");
		fireEvent.keyDown(area, { key: "Enter", shiftKey: true });
		expect(onSend).not.toHaveBeenCalled();
	});

	test("composing Enter does not send", () => {
		const { area, onSend } = bubble();
		typeLines(area, "hello");
		const event = new KeyboardEvent("keydown", {
			key: "Enter",
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(event, "isComposing", { value: true });
		fireEvent(area, event);
		expect(onSend).not.toHaveBeenCalled();
	});

	test("empty draft is ignored", () => {
		const { area, onSend } = bubble();
		typeLines(area, "   \n  ");
		fireEvent.keyDown(area, { key: "Enter" });
		expect(onSend).not.toHaveBeenCalled();
	});

	test("paste inserts plain text with line breaks", () => {
		const { area } = bubble();
		area.focus();
		fireEvent.paste(area, {
			clipboardData: { getData: () => "first\nsecond", files: [], items: [] },
		});
		expect(area.textContent).toContain("first\nsecond");
		expect(area.querySelectorAll("*")).toHaveLength(0);
	});

	test("paste with image saves and inserts a backticked ref", async () => {
		const onInput = vi.fn();
		const { area } = bubble({ onInput });
		setCaretAtEnd(area);
		pasteImage(area);
		await waitFor(() => expect(area.textContent).toBe(`\`${attachmentPath}\``));
		expect(area.textContent).not.toContain("\n");
		expect(vi.mocked(saveAttachment)).toHaveBeenCalledTimes(1);
		expect(onInput).toHaveBeenCalled();
	});

	test("mid-word paste pads both sides", async () => {
		const { area } = bubble();
		typeLines(area, "helloworld");
		setCaretAtOffset(area, 5);
		pasteImage(area);
		await waitFor(() =>
			expect(area.textContent).toBe(`hello \`${attachmentPath}\` world`),
		);
		expect(area.textContent).not.toContain("\n");
	});

	test("paste after a space adds no double space", async () => {
		const { area } = bubble();
		typeLines(area, "word ");
		setCaretAtEnd(area);
		pasteImage(area);
		await waitFor(() =>
			expect(area.textContent).toBe(`word \`${attachmentPath}\``),
		);
		expect(area.textContent).not.toContain("  ");
		expect(area.textContent).not.toContain("\n");
	});

	test("paste before a space adds none", async () => {
		const { area } = bubble();
		typeLines(area, " word");
		setCaretAtOffset(area, 0);
		pasteImage(area);
		await waitFor(() =>
			expect(area.textContent).toBe(`\`${attachmentPath}\` word`),
		);
		expect(area.textContent).not.toContain("  ");
		expect(area.textContent).not.toContain("\n");
	});

	test("unsupported and oversize images never reach IPC", async () => {
		const onAttachmentError = vi.fn();
		const { area } = bubble({ onAttachmentError });
		setCaretAtEnd(area);
		const badType = new File(["<svg/>"], "vec.svg", { type: "image/svg+xml" });
		const big = pngFile("big.png");
		Object.defineProperty(big, "size", { value: MAX_BYTES + 1 });
		pasteFiles(area, [badType]);
		pasteFiles(area, [big]);
		await waitFor(() => expect(onAttachmentError).toHaveBeenCalledTimes(2));
		expect(vi.mocked(saveAttachment)).not.toHaveBeenCalled();
		expect(area.textContent).toBe("");
	});

	test("backend failure routes to onAttachmentError and inserts nothing", async () => {
		const onAttachmentError = vi.fn();
		const { area } = bubble({ onAttachmentError });
		setCaretAtEnd(area);
		vi.mocked(saveAttachment).mockRejectedValue(new Error("boom"));
		pasteFiles(area, [pngFile()]);
		await waitFor(() => expect(onAttachmentError).toHaveBeenCalledWith("boom"));
		expect(area.textContent).toBe("");
	});

	test("realistic typing stays sendable", async () => {
		const user = userEvent.setup();
		const { area, onSend } = bubble();
		await user.click(area);
		await user.keyboard("line one{Shift>}{Enter}{/Shift}line two{Enter}");
		expect(onSend).toHaveBeenCalledWith("line one\nline two");
	});

	test("mounts with initial text and caret at end", async () => {
		const user = userEvent.setup();
		const onSend = vi.fn();
		const { area } = bubble({ initialText: "TEMPLATE", onSend });
		expect(area.textContent).toBe("TEMPLATE");
		await user.keyboard("!{Enter}");
		expect(onSend).toHaveBeenCalledWith("TEMPLATE!");
		expect(area.textContent).toBe("");
	});

	test("reports edits through onInput", () => {
		const onInput = vi.fn();
		const { area } = bubble({ onInput });
		typeLines(area, "hello");
		fireEvent.input(area);
		expect(onInput).toHaveBeenCalledWith("hello");
	});
});

const ghostCompletions = [
	{ name: "plan-ui", description: "Plans UI changes" },
	{ name: "gh-stack", description: "Manages stacked PRs" },
];

function typeSlash(area: HTMLElement, text: string) {
	area.focus();
	area.textContent = text;
	const range = document.createRange();
	range.selectNodeContents(area);
	range.collapse(false);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
	fireEvent.input(area);
}

function caretOffset(): number | null {
	const selection = window.getSelection();
	if (selection === null || selection.rangeCount === 0) return null;
	const range = selection.getRangeAt(0);
	return range.startOffset;
}

describe("ghost completion", () => {
	test("leading slash paints the ghost suffix", () => {
		const { area } = bubble({ completions: ghostCompletions });
		typeSlash(area, "/pl");
		const ghost = area.querySelector("[data-ghost]");
		expect(ghost?.textContent).toBe("an-ui");
		expect(ghost?.getAttribute("contenteditable")).toBe("false");
	});

	test("Tab accepts and puts the caret after the insert", () => {
		const { area } = bubble({ completions: ghostCompletions });
		typeSlash(area, "/pl");
		fireEvent.keyDown(area, { key: "Tab" });
		expect(area.textContent).toBe("/plan-ui ");
		expect(area.querySelector("[data-ghost]")).toBeNull();
		expect(caretOffset()).toBe("/plan-ui ".length);
	});

	test("Enter sends the typed text with the ghost stripped", () => {
		const onInput = vi.fn();
		const { area, onSend } = bubble({
			completions: ghostCompletions,
			onInput,
		});
		typeSlash(area, "/pl");
		expect(area.querySelector("[data-ghost]")).not.toBeNull();
		expect(onInput).toHaveBeenLastCalledWith("/pl");
		fireEvent.keyDown(area, { key: "Enter" });
		expect(onSend).toHaveBeenCalledWith("/pl");
		expect(area.textContent).toBe("");
	});

	test("Escape dismisses until the next input", () => {
		const { area, onSend } = bubble({ completions: ghostCompletions });
		typeSlash(area, "/pl");
		expect(area.querySelector("[data-ghost]")).not.toBeNull();
		fireEvent.keyDown(area, { key: "Escape" });
		expect(area.querySelector("[data-ghost]")).toBeNull();
		expect(onSend).not.toHaveBeenCalled();
		fireEvent.keyDown(area, { key: "Enter" });
		expect(onSend).toHaveBeenCalledWith("/pl");
		typeSlash(area, "/pl");
		expect(area.querySelector("[data-ghost]")).not.toBeNull();
	});

	test("image paste beside a ghost syncs stripped text", async () => {
		const onInput = vi.fn();
		const { area } = bubble({ completions: ghostCompletions, onInput });
		typeSlash(area, "/pl");
		expect(area.querySelector("[data-ghost]")).not.toBeNull();
		pasteImage(area);
		await waitFor(() =>
			expect(area.textContent).toBe(`/pl \`${attachmentPath}\``),
		);
		expect(onInput).toHaveBeenLastCalledWith(`/pl \`${attachmentPath}\``);
		expect(area.querySelector("[data-ghost]")).toBeNull();
	});

	test("mid-text slashes and @ mentions never complete", () => {
		const { area } = bubble({ completions: ghostCompletions });
		typeSlash(area, "fix /pl");
		expect(area.querySelector("[data-ghost]")).toBeNull();
		typeSlash(area, "@pl");
		expect(area.querySelector("[data-ghost]")).toBeNull();
	});

	test("composing Tab never hijacks IME", () => {
		const { area } = bubble({ completions: ghostCompletions });
		typeSlash(area, "/pl");
		const event = new KeyboardEvent("keydown", {
			key: "Tab",
			bubbles: true,
			cancelable: true,
		});
		Object.defineProperty(event, "isComposing", { value: true });
		fireEvent(area, event);
		expect(ghostText(area)).toBe("/pl");
		expect(area.querySelector("[data-ghost]")).not.toBeNull();
	});
});
