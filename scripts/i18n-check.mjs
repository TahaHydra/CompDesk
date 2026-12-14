// Prints every localization gap found by scripts/i18n-audit.mjs and exits with 1 when there is one.
import { auditProject, placeholderMismatches, readFrenchDictionary } from './i18n-audit.mjs';

const root = process.cwd();
const { entries, duplicates } = readFrenchDictionary(root);
const { missing, unwrapped } = auditProject(root, entries);
const mismatched = placeholderMismatches(entries);
for (const item of missing) console.error(`missing French   ${item.file}:${item.line}  ${JSON.stringify(item.text)}`);
for (const item of unwrapped) console.error(`not translated   ${item.file}:${item.line}  ${JSON.stringify(item.text)}`);
for (const key of duplicates) console.error(`duplicate key    ${JSON.stringify(key)}`);
for (const key of mismatched) console.error(`placeholders     ${JSON.stringify(key)}`);
const problems = missing.length + unwrapped.length + duplicates.length + mismatched.length;
console.log(problems ? `${problems} localization problem(s).` : `Localization is complete: ${Object.keys(entries).length} French entries.`);
process.exitCode = problems ? 1 : 0;
