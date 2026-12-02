use std::path::{Path, PathBuf};

const MAX_INLINED_FILE_CHARS: usize = 200_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CustomCommand {
    pub(crate) name: String,
    pub(crate) body: String,
    pub(crate) path: PathBuf,
}

pub(crate) fn commands_dir(data_dir: &Path) -> PathBuf {
    super::task_prompt::skills_dir(data_dir).with_file_name("commands")
}

fn derived_name(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?.with_extension("");
    let parts: Vec<String> = relative
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join(":"))
}

fn load_command(root: &Path, path: &Path) -> Option<CustomCommand> {
    let content = std::fs::read_to_string(path).ok()?;
    let (frontmatter, body) = super::skill_recommendation::metadata::split_frontmatter(&content);
    let name = frontmatter
        .as_ref()
        .and_then(|fields| fields.get("name"))
        .and_then(|value| value.as_str())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| derived_name(root, path))?;
    Some(CustomCommand {
        name,
        body,
        path: path.to_path_buf(),
    })
}

pub(crate) fn find_command(root: &Path, name: &str) -> Option<CustomCommand> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
            } else if path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
            {
                if let Some(command) = load_command(root, &path) {
                    if command.name == name {
                        return Some(command);
                    }
                }
            }
        }
    }
    None
}

pub(crate) fn parse_invocation(content: &str) -> Option<(&str, &str)> {
    let rest = content.trim_start().strip_prefix('/')?;
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let name = &rest[..end];
    (!name.is_empty() && !name.contains('/')).then(|| (name, rest[end..].trim()))
}

fn resolve_reference(token: &str, base: &Path) -> Option<PathBuf> {
    let raw = token.trim_end_matches(|c: char| {
        matches!(c, '.' | ',' | ';' | ':' | ')' | ']' | '`' | '"' | '\'')
    });
    let home = dirs::home_dir();
    let path = if let Some(rest) = raw
        .strip_prefix("~/")
        .or_else(|| raw.strip_prefix("$HOME/"))
    {
        home?.join(rest)
    } else {
        let path = PathBuf::from(raw);
        if path.is_absolute() {
            path
        } else {
            base.join(path)
        }
    };
    path.is_file().then_some(path)
}

fn referenced_files(body: &str, base: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    for token in body.split_whitespace() {
        let Some(reference) = token
            .trim_start_matches(|c: char| matches!(c, '`' | '"' | '\'' | '('))
            .strip_prefix('@')
            .filter(|rest| !rest.is_empty())
        else {
            continue;
        };
        if let Some(path) = resolve_reference(reference, base) {
            if !files.contains(&path) {
                files.push(path);
            }
        }
    }
    files
}

pub(crate) fn expand_command(command: &CustomCommand, arguments: &str) -> String {
    let body = command.body.replace("$ARGUMENTS", arguments);
    let base = command.path.parent().unwrap_or(Path::new("."));
    let arguments_part = if arguments.is_empty() {
        String::new()
    } else {
        format!(" with arguments: {arguments}")
    };
    let mut expanded = format!(
        "[Command: /{name}]\nThe user invoked the command `/{name}`{arguments_part}. Follow these instructions for this request:\n\n{body}",
        name = command.name,
        body = body.trim(),
    );
    for path in referenced_files(&body, base) {
        let Ok(content) = std::fs::read_to_string(&path) else {
            continue;
        };
        let content: String = content.chars().take(MAX_INLINED_FILE_CHARS).collect();
        expanded.push_str(&format!(
            "\n\n<file path=\"{}\">\n{}\n</file>",
            path.display(),
            content.trim_end()
        ));
    }
    expanded
}

pub(crate) fn expand_invocation(data_dir: &Path, content: &str) -> Option<String> {
    let (name, arguments) = parse_invocation(content)?;
    let command = find_command(&commands_dir(data_dir), name)?;
    Some(expand_command(&command, arguments))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, relative: &str, content: &str) -> PathBuf {
        let path = root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn a_namespaced_command_expands_with_its_arguments_and_the_files_it_references() {
        let root = tempfile::tempdir().unwrap();
        write(
            root.path(),
            "gsd/workflows/note.md",
            "Append the note to NOTES.md",
        );
        write(
            root.path(),
            "gsd/note.md",
            "---\ndescription: Capture an idea\n---\nSave this: $ARGUMENTS\nFollow `@workflows/note.md`.",
        );

        let command = find_command(root.path(), "gsd:note").expect("command");
        let expanded = expand_command(&command, "buy milk");

        assert!(expanded.starts_with("[Command: /gsd:note]"));
        assert!(expanded.contains("Save this: buy milk"));
        assert!(expanded.contains("Append the note to NOTES.md"));
        assert!(!expanded.contains("description: Capture an idea"));
    }

    #[test]
    fn frontmatter_names_win_and_unknown_or_path_like_inputs_are_left_alone() {
        let root = tempfile::tempdir().unwrap();
        write(
            root.path(),
            "review.md",
            "---\nname: code-review\n---\nReview the diff",
        );

        assert!(find_command(root.path(), "code-review").is_some());
        assert!(find_command(root.path(), "review").is_none());
        assert_eq!(
            parse_invocation("/code-review  main"),
            Some(("code-review", "main"))
        );
        assert_eq!(parse_invocation("/home/user/file.txt"), None);
        assert_eq!(parse_invocation("hello /code-review"), None);
    }
}
