// The one masking implementation (D20 Stage 1). Comments, string
// literals, and REGEX LITERALS are blanked; OFFSETS AND LENGTH ARE
// PRESERVED — every char becomes a space except newlines, so a position
// computed on the masked text addresses the same char in the raw source.
//
// Regex literals must be masked because they may contain quote
// characters: an unmasked /["']/ opens a phantom string that swallows
// every line after it (found by slop flagging imports whose
// type-position uses had been masked out of existence).
//
// Two host-side consumers share it: ctx.files.readMasked (the sdk — what
// doctors pattern-match against) and the capability gate (capabilities.ts —
// so the Confinement tripwire and the doctors see the same code). The
// single-file law forbids DOCTORS from importing it; they get it through
// ctx. First-party host code has no such constraint, so there is exactly
// one copy, here.
// A `/` opens a regex literal (not division) after these characters or
// after these keywords; anywhere else it divides. `<` and `>` are
// deliberately absent: a `/` right after `<` is a JSX CLOSING TAG
// (`</Link>`), and treating it as a regex opener phantom-masks the rest
// of the component — the 0.0.4 false-positive mechanism. Comparison
// operators before a regex (`a < /re/.test(x)`) are vanishingly rare
// next to JSX.
const REGEX_PRECEDER_CHARS = "=([{,;:!&|?+-*%^~";
const REGEX_PRECEDER_WORDS = new Set([
    "return", "typeof", "instanceof", "in", "of", "case", "delete", "void",
    "throw", "new", "do", "else", "yield", "await",
]);
export function maskNonCode(source, options = {}) {
    var _a;
    const chars = source.split("");
    let index = 0;
    let lastCodeChar = "";
    let lastWord = "";
    // One entry per open `${`: the brace depth of the code around that
    // template, restored when the expression closes. A stack, not recursion:
    // nesting depth is chosen by whoever wrote the source.
    const enclosingDepths = [];
    let braceDepth = 0;
    // Blanks template text from `from` to the closing backtick or to the next
    // `${`, and answers where code resumes.
    const blankTemplateText = (from) => {
        let cursor = from;
        let expression = false;
        while (cursor < source.length) {
            const c = source[cursor];
            if (c === "\\") {
                cursor += 2;
            }
            else if (c === "`") {
                cursor += 1;
                break;
            }
            else if (c === "$" && source[cursor + 1] === "{") {
                cursor += 2;
                expression = true;
                break;
            }
            else {
                cursor += 1;
            }
        }
        const stop = Math.min(cursor, source.length);
        for (let position = from; position < stop; position += 1) {
            if (chars[position] !== "\n")
                chars[position] = " ";
        }
        if (expression) {
            enclosingDepths.push(braceDepth);
            braceDepth = 0;
            // An expression starts here, so a `/` opens a regex literal.
            lastCodeChar = "(";
            lastWord = "";
        }
        return stop;
    };
    while (index < source.length) {
        const char = source[index];
        const next = source[index + 1];
        if (char === "/" && next === "/") {
            const end = source.indexOf("\n", index + 2);
            const stop = end === -1 ? source.length : end;
            for (let cursor = index; cursor < stop; cursor += 1)
                chars[cursor] = " ";
            lastCodeChar = "";
            lastWord = "";
            index = stop;
        }
        else if (char === "/" && next === "*") {
            const end = source.indexOf("*/", index + 2);
            const stop = end === -1 ? source.length : end + 2;
            for (let cursor = index; cursor < stop; cursor += 1) {
                if (chars[cursor] !== "\n")
                    chars[cursor] = " ";
            }
            index = stop;
        }
        else if (char === "`" && options.templateExpressions) {
            chars[index] = " ";
            index = blankTemplateText(index + 1);
        }
        else if (char === "}" && enclosingDepths.length > 0 && braceDepth === 0) {
            // The `}` that closes a template expression: template text resumes.
            chars[index] = " ";
            braceDepth = (_a = enclosingDepths.pop()) !== null && _a !== void 0 ? _a : 0;
            index = blankTemplateText(index + 1);
        }
        else if (char === "'" || char === '"' || char === "`") {
            const quote = char;
            let cursor = index + 1;
            while (cursor < source.length) {
                if (source[cursor] === "\\") {
                    cursor += 2;
                }
                else if (source[cursor] === quote) {
                    cursor += 1;
                    break;
                }
                else {
                    cursor += 1;
                }
            }
            for (let position = index; position < cursor; position += 1) {
                if (chars[position] !== "\n")
                    chars[position] = " ";
            }
            index = cursor;
        }
        else if (char === "/" && opensRegex(source, index, lastCodeChar, lastWord)) {
            // Regex literal: scan to its closing unescaped slash (a slash
            // inside a [...] class does not close) plus any flags, mask the
            // whole span — the quotes inside regexes are the phantom-string
            // source this fix exists for.
            let cursor = index + 1;
            let inClass = false;
            while (cursor < source.length) {
                const c = source[cursor];
                if (c === "\\") {
                    cursor += 2;
                    continue;
                }
                if (inClass) {
                    if (c === "]")
                        inClass = false;
                }
                else if (c === "[") {
                    inClass = true;
                }
                else if (c === "/" || c === "\n") {
                    break;
                }
                cursor += 1;
            }
            if (cursor < source.length && source[cursor] === "/")
                cursor += 1;
            while (cursor < source.length && /[a-z]/.test(source[cursor]))
                cursor += 1;
            for (let position = index; position < cursor; position += 1) {
                if (chars[position] !== "\n")
                    chars[position] = " ";
            }
            lastCodeChar = "/";
            lastWord = "";
            index = cursor;
        }
        else {
            if (enclosingDepths.length > 0) {
                if (char === "{")
                    braceDepth += 1;
                else if (char === "}")
                    braceDepth -= 1;
            }
            if (/\S/.test(char)) {
                lastCodeChar = char;
                if (/[A-Za-z0-9_$]/.test(char)) {
                    lastWord += char;
                }
                else {
                    lastWord = "";
                }
            }
            index += 1;
        }
    }
    return chars.join("");
}
function opensRegex(source, index, lastCodeChar, lastWord) {
    if (lastCodeChar === "")
        return true; // start of file
    if (REGEX_PRECEDER_CHARS.includes(lastCodeChar))
        return true;
    if (/[A-Za-z0-9_$]/.test(lastCodeChar) && REGEX_PRECEDER_WORDS.has(lastWord))
        return true;
    return false;
}
