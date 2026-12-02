export function shortPath(path: string, home: string | null): string {
	if (!home) return path;
	const root = home.replace(/\/+$/, "");
	if (!root) return path;
	if (path === root) return "~";
	if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`;
	return path;
}
