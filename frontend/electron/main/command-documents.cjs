const fs = require('fs');
const path = require('path');

function frontmatterFields(content) {
    const lines = content.split(/\r?\n/);
    if (lines[0]?.trim() !== '---') return {};
    const fields = {};
    for (const line of lines.slice(1)) {
        if (line.trim() === '---') return fields;
        const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (match) fields[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    return {};
}

function listCommandDocuments(commandsRoot) {
    const root = path.resolve(commandsRoot);
    const commands = [];
    const pending = [''];
    while (pending.length > 0) {
        const relativeDir = pending.pop();
        let entries;
        try {
            entries = fs.readdirSync(path.join(root, relativeDir), { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                pending.push(relativePath);
            } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
                let fields = {};
                try {
                    fields = frontmatterFields(fs.readFileSync(path.join(root, relativePath), 'utf8'));
                } catch {
                    continue;
                }
                commands.push({
                    name: fields.name || relativePath.replace(/\.md$/i, '').split('/').join(':'),
                    description: fields.description || '',
                    argumentHint: fields['argument-hint'] || '',
                });
            }
        }
    }
    return commands.sort((left, right) => left.name.localeCompare(right.name));
}

module.exports = { listCommandDocuments };
