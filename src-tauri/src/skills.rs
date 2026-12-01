// Local skill discovery for the `/` ghost: the ACP catalog carries no
// skills, so the ghost lists local ones from global and project skill
// directories. Pure file IO, scanned once per window at `open_repo`.
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::types::CompletionView;

/// Project skill vendors, matching the global vendor set.
const VENDORS: [&str; 3] = ["opencode", "claude", "agents"];

/// Levels below each source root the walk descends.
const MAX_DEPTH: usize = 6;

/// Scan every skill source for one repo root: the three global vendor
/// directories, then project vendor directories from the filesystem root
/// down to the repo so nearer directories win. Later sources overwrite
/// earlier ones on ID collision; the merged list sorts by name so the
/// ghost order never depends on filesystem order. Pure file IO.
pub fn discover(repo_root: &Path) -> Vec<CompletionView> {
    discover_with_home(repo_root, home_dir().as_deref())
}

/// Scan with an explicit home directory. Test seam: production passes the
/// real home, tests pass a tempdir. Pure file IO.
fn discover_with_home(repo_root: &Path, home: Option<&Path>) -> Vec<CompletionView> {
    let mut found: HashMap<String, String> = HashMap::new();
    for root in source_roots(repo_root, home) {
        scan_root(&root, &mut found);
    }
    let mut out: Vec<CompletionView> = found
        .into_iter()
        .map(|(name, description)| CompletionView { name, description })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Every skill source in override order: global vendors first, then one
/// vendor directory per ancestor from the filesystem root down to the
/// repo, so nearer directories win. Pure.
fn source_roots(repo_root: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = home {
        roots.push(home.join(".config/opencode/skills"));
        roots.push(home.join(".claude/skills"));
        roots.push(home.join(".agents/skills"));
    }
    let mut chain: Vec<&Path> = repo_root.ancestors().collect();
    chain.reverse();
    for dir in chain {
        for vendor in VENDORS {
            roots.push(dir.join(format!(".{vendor}/skills")));
        }
    }
    roots
}

/// Merge one source root's skills into the shared map, later calls
/// overwriting earlier ones. A directory holding `SKILL.md` directly is a
/// nested skill and never descends further; other `*.md` files are flat
/// skills. Hidden entries and `node_modules` are skipped everywhere.
fn scan_root(root: &Path, found: &mut HashMap<String, String>) {
    walk(root, 0, found);
}

/// One directory level of the walk. `depth` counts levels below the
/// source root; deeper levels stay unvisited. Pure file IO.
fn walk(dir: &Path, depth: usize, found: &mut HashMap<String, String>) {
    let mut entries: Vec<PathBuf> = match std::fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .collect(),
        Err(_) => return,
    };
    entries.sort();
    if has_skill_file(dir) {
        if let Some(name) = dir.file_name().and_then(|name| name.to_str())
            && let Some(description) = skill_description(&dir.join("SKILL.md"))
        {
            found.insert(name.to_string(), description);
        }
        return;
    }
    for path in entries {
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        if path.is_dir() {
            if depth < MAX_DEPTH {
                walk(&path, depth + 1, found);
            }
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("md")
            && let Some(stem) = path.file_stem().and_then(|stem| stem.to_str())
            && let Some(description) = skill_description(&path)
        {
            found.insert(stem.to_string(), description);
        }
    }
}

/// True when the directory holds a nested skill directly. Pure file IO.
fn has_skill_file(dir: &Path) -> bool {
    dir.join("SKILL.md").is_file()
}

/// The frontmatter `description` of one skill file, or `None` when the
/// file is undescribed: the ghost skips undescribed skills. Pure file IO.
fn skill_description(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    parse_description(&text)
}

/// Parse the frontmatter `description` from one skill file's text: plain,
/// single- or double-quoted, or a `|` literal (`>` folded accepted the
/// same way). Only the first `description` key counts, and only at the
/// top level of the frontmatter. Empty means undescribed. Pure.
fn parse_description(text: &str) -> Option<String> {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return None;
    }
    let mut body: Vec<&str> = Vec::new();
    let mut closed = false;
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            closed = true;
            break;
        }
        body.push(line);
    }
    if !closed {
        return None;
    }
    let mut index = 0;
    while index < body.len() {
        if let Some(rest) = description_value(body[index]) {
            let rest = rest.trim();
            if rest.is_empty() {
                return None;
            }
            if rest.starts_with('|') {
                return literal_block(&body[index + 1..]);
            }
            if rest.starts_with('>') {
                return folded_block(&body[index + 1..]);
            }
            return scalar_value(rest);
        }
        index += 1;
    }
    None
}

/// The value after a top-level `description:` key, or `None` when the
/// line is indented or names another key. Pure.
fn description_value(line: &str) -> Option<&str> {
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    let after = line.strip_prefix("description")?;
    let after = after.trim_start();
    after.strip_prefix(':')
}

/// One scalar description: surrounding single or double quotes come off,
/// anything else reads verbatim. Empty means undescribed. Pure.
fn scalar_value(rest: &str) -> Option<String> {
    let unquoted = rest
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .map(|inner| inner.replace("\\\"", "\"").replace("\\\\", "\\"))
        .or_else(|| {
            rest.strip_prefix('\'')
                .and_then(|inner| inner.strip_suffix('\''))
                .map(|inner| inner.replace("''", "'"))
        })
        .unwrap_or_else(|| rest.to_string());
    let trimmed = unquoted.trim().to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

/// A `|` literal block: the indented run after the key, joined by
/// newlines with trailing blank lines trimmed. Empty means undescribed.
/// Pure.
fn literal_block(following: &[&str]) -> Option<String> {
    let content = indented_content(following)?;
    let text = content.join("\n").trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// A `>` folded block: like the literal block with single newlines
/// folded to spaces. Pure.
fn folded_block(following: &[&str]) -> Option<String> {
    let content = indented_content(following)?;
    let mut out = String::new();
    for line in content {
        if line.trim().is_empty() {
            out.push('\n');
        } else {
            if !out.is_empty() && !out.ends_with('\n') {
                out.push(' ');
            }
            out.push_str(line.trim());
        }
    }
    let text = out.trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// The indented run after a block key, de-indented by the shallowest
/// content line. Blank lines ride along; the run ends at the first
/// non-indented, non-blank line. `None` when no content lines follow.
/// Pure.
fn indented_content<'a>(following: &[&'a str]) -> Option<Vec<&'a str>> {
    let mut run: Vec<&str> = Vec::new();
    for line in following {
        if line.trim().is_empty() || line.starts_with(' ') || line.starts_with('\t') {
            run.push(line);
        } else {
            break;
        }
    }
    let indent = run
        .iter()
        .filter(|line| !line.trim().is_empty())
        .map(|line| line.len() - line.trim_start().len())
        .min()?;
    Some(
        run.into_iter()
            .map(|line| {
                if line.trim().is_empty() {
                    ""
                } else {
                    &line[indent.min(line.len())..]
                }
            })
            .collect(),
    )
}

/// Home directory for the global skill sources. `None` means project
/// sources only.
fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, content).expect("write");
    }

    fn described(description: &str) -> String {
        format!("---\ndescription: {description}\n---\n# Skill\n")
    }

    fn home_and_repo() -> (tempfile::TempDir, tempfile::TempDir) {
        (
            tempfile::tempdir().expect("home"),
            tempfile::tempdir().expect("repo"),
        )
    }

    #[test]
    fn flat_and_nested_ids_resolve() {
        let (home, repo) = home_and_repo();
        write(
            &home.path().join(".claude/skills/foo.md"),
            &described("flat skill"),
        );
        write(
            &repo.path().join(".opencode/skills/bar/SKILL.md"),
            &described("nested skill"),
        );
        let found = discover_with_home(repo.path(), Some(home.path()));
        assert_eq!(
            found,
            vec![
                CompletionView {
                    name: "bar".to_string(),
                    description: "nested skill".to_string(),
                },
                CompletionView {
                    name: "foo".to_string(),
                    description: "flat skill".to_string(),
                },
            ]
        );
    }

    #[test]
    fn later_sources_win_on_id_collision() {
        let (home, repo) = home_and_repo();
        write(
            &home.path().join(".config/opencode/skills/dup.md"),
            &described("global opencode"),
        );
        write(
            &home.path().join(".claude/skills/dup.md"),
            &described("global claude"),
        );
        write(
            &repo.path().join(".agents/skills/dup.md"),
            &described("project agents"),
        );
        let found = discover_with_home(repo.path(), Some(home.path()));
        assert_eq!(
            found,
            vec![CompletionView {
                name: "dup".to_string(),
                description: "project agents".to_string(),
            }]
        );
    }

    #[test]
    fn nearer_project_directories_win() {
        let (home, _repo) = home_and_repo();
        let base = tempfile::tempdir().expect("base");
        let parent = base.path().join("parent");
        let repo = parent.join("repo");
        write(
            &parent.join(".opencode/skills/dup.md"),
            &described("parent loses"),
        );
        write(
            &repo.join(".opencode/skills/dup.md"),
            &described("repo wins"),
        );
        let found = discover_with_home(&repo, Some(home.path()));
        assert_eq!(
            found,
            vec![CompletionView {
                name: "dup".to_string(),
                description: "repo wins".to_string(),
            }]
        );
    }

    #[test]
    fn hidden_and_node_modules_entries_skip() {
        let (home, repo) = home_and_repo();
        let root = repo.path().join(".opencode/skills");
        write(&root.join(".hidden.md"), &described("hidden file"));
        write(&root.join(".hdir/SKILL.md"), &described("hidden dir"));
        write(
            &root.join("node_modules/evil.md"),
            &described("bundled dep"),
        );
        write(&root.join("visible.md"), &described("visible"));
        let found = discover_with_home(repo.path(), Some(home.path()));
        assert_eq!(
            found,
            vec![CompletionView {
                name: "visible".to_string(),
                description: "visible".to_string(),
            }]
        );
    }

    #[test]
    fn walk_stops_six_levels_below_the_source() {
        let (home, repo) = home_and_repo();
        let root = repo.path().join(".opencode/skills");
        let mut shallow = root.clone();
        for level in 0..6 {
            shallow = shallow.join(format!("l{level}"));
        }
        write(&shallow.join("SKILL.md"), &described("six below"));
        let mut deep = root.clone();
        for level in 0..7 {
            deep = deep.join(format!("d{level}"));
        }
        write(&deep.join("SKILL.md"), &described("seven below"));
        let found = discover_with_home(repo.path(), Some(home.path()));
        assert!(
            found
                .iter()
                .any(|entry| entry.name == "l5" && entry.description == "six below"),
            "six levels below the root still resolves, got {found:?}"
        );
        assert!(
            found.iter().all(|entry| entry.name != "d6"),
            "seven levels below the root stays unvisited, got {found:?}"
        );
    }

    #[test]
    fn undescribed_skills_stay_out() {
        let (home, repo) = home_and_repo();
        let root = repo.path().join(".opencode/skills");
        write(&root.join("bare.md"), "# No frontmatter\n");
        write(
            &root.join("nodesc.md"),
            "---\nname: nodesc\n---\n# No description\n",
        );
        write(&root.join("empty.md"), "---\ndescription:\n---\n# Empty\n");
        write(
            &root.join("unclosed.md"),
            "---\ndescription: hung\n# No fence\n",
        );
        write(&root.join("kept.md"), &described("kept"));
        let found = discover_with_home(repo.path(), Some(home.path()));
        assert_eq!(
            found,
            vec![CompletionView {
                name: "kept".to_string(),
                description: "kept".to_string(),
            }]
        );
    }

    #[test]
    fn literal_blocks_join_lines() {
        let text = "---\ndescription: |\n  First line\n  Second line\n---\n# Skill\n";
        assert_eq!(
            parse_description(text),
            Some("First line\nSecond line".to_string())
        );
    }

    #[test]
    fn quoted_and_folded_scalars_parse() {
        assert_eq!(
            parse_description("---\ndescription: \"quoted here\"\n---\n"),
            Some("quoted here".to_string())
        );
        assert_eq!(
            parse_description("---\ndescription: 'it''s quoted'\n---\n"),
            Some("it's quoted".to_string())
        );
        assert_eq!(
            parse_description("---\ndescription: >\n  folded\n  lines\n---\n"),
            Some("folded lines".to_string())
        );
        assert_eq!(
            parse_description("---\n  description: indented\n---\n"),
            None,
            "indented keys are not top-level frontmatter"
        );
    }
}
