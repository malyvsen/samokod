export function shortPath(path: string, home: string | null): string {
	if (home === null || home === "") return path;
	const normalized = home.replace(/\/+$/, "");
	if (normalized === "") return path;
	if (path === normalized) return "~";
	if (path.startsWith(`${normalized}/`))
		return `~/${path.slice(normalized.length + 1)}`;
	return path;
}
