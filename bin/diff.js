import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resolveFinding } from "./contract.js";
import { runCohort } from "./cohort.js";
import { deriveSummary } from "./summary.js";
import { captureScan, entriesOf, invalidateChangedFiles, } from "./scan-capture.js";
import { compareOccurrences, comparableScans, digestTextFile, doctorDigests, IDENTITY_SCHEMA_VERSION, scanProvenance, } from "./identity.js";
// Raw causes, no flag prefixes: the caller attaches the context and the
// remedy that actually matches (a missing binary wants "install git";
// a not-a-repo exit wants git's own stderr, which already says so).
function git(args, cwd) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.error) {
        return { ok: false, cause: "git is not on PATH — --base needs it (install git, or diff manually)" };
    }
    if (r.status !== 0) {
        return { ok: false, cause: "git " + args.slice(0, 2).join(" ") + " failed: " + String(r.stderr).trim() };
    }
    return { ok: true, out: String(r.stdout).trim() };
}
// The rich projection of chosen entries — severities and doctor ids for the
// gate and the report, joined back through the identity layer's indices.
function joinFindings(entries, indices) {
    return indices.map((i) => {
        const { f, g } = entries[i];
        return {
            doctorId: g.meta.id,
            ...(f.rule !== undefined ? { rule: f.rule } : {}),
            file: f.file,
            line: f.line,
            ...(f.column !== undefined ? { column: f.column } : {}),
            severity: resolveFinding(g.meta, f).severity,
        };
    });
}
// The HEAD cohort has already run and its capture has been taken at
// scan-adjacency by the caller; only the base side scans here.
export async function runDiff(spec, baseRef, head) {
    var _a;
    const repoRootR = git(["rev-parse", "--show-toplevel"], spec.targetDir);
    if (!repoRootR.ok) {
        throw new Error("--base failed: " + repoRootR.cause);
    }
    // git reports the canonical path (/private/var on macOS, long names with
    // forward slashes on Windows) while callers may hold a symlinked or 8.3
    // short spelling. Canonicalize both through the operating system, or a
    // target inside the repository looks "outside" it.
    const repoRoot = fs.realpathSync.native(repoRootR.out);
    const rel = path.relative(repoRoot, fs.realpathSync.native(spec.targetDir));
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`--base needs the target inside the git repository (target ${spec.targetDir}, repo ${repoRoot})`);
    }
    const baseShaR = git(["merge-base", baseRef, "HEAD"], repoRoot);
    if (!baseShaR.ok) {
        throw new Error(`--base failed to resolve "${baseRef}": ` + baseShaR.cause);
    }
    const baseSha = baseShaR.out;
    // Head-side provenance: the commit the working tree sits on, and whether
    // the scan's real input (the working tree) differed from it.
    const headShaR = git(["rev-parse", "HEAD"], repoRoot);
    if (!headShaR.ok) {
        throw new Error("--base failed to read HEAD: " + headShaR.cause);
    }
    const headSha = headShaR.out;
    const statusR = git(["status", "--porcelain"], repoRoot);
    const headDirty = statusR.ok ? statusR.out.length > 0 : true;
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-base-"));
    try {
        // Base-side provenance is captured BEFORE its scan — bracketing the
        // execution it describes, the same law the head capture follows.
        const baseDigests = doctorDigests(spec.doctors, digestTextFile);
        const addR = git(["worktree", "add", "--detach", worktree, baseSha], repoRoot);
        if (!addR.ok) {
            throw new Error("--base failed to materialize the base tree: " + addR.cause);
        }
        // A subpath that doesn't exist at the base is a directory HEAD
        // invented — its base findings are honestly empty, not a failure.
        const baseTarget = path.join(worktree, rel);
        let baseGroups = [];
        let baseAnalysisAvailable = false;
        let baseDigestsPost = [];
        let baseSources = new Map();
        let baseEvidence = { occurrences: [], unreadableFiles: [], contextUnavailableFiles: [] };
        if (fs.existsSync(baseTarget)) {
            const baseRun = await runCohort({ ...spec, targetDir: baseTarget });
            if (baseRun.crashed.length > 0) {
                // The loud abort: never gate on a partial base.
                const names = baseRun.crashed.map(c => c.id).join(", ");
                throw new Error(`--base aborted: the base scan crashed (${names}) — a partial baseline would dress pre-existing findings up as added. Details:\n`
                    + baseRun.crashed.map(c => c.detail).join("\n"));
            }
            // Deduped like the HEAD side — both sets read through the one
            // derivation, so the gate counts what the report shows. Evidence is
            // captured immediately after this scan, from an immutable source
            // map, mirroring the head capture.
            baseGroups = deriveSummary(baseRun).groups;
            baseAnalysisAvailable = (_a = baseRun.analysisAvailable) !== null && _a !== void 0 ? _a : false;
            baseDigestsPost = baseDigests;
            const baseCapture = captureScan(baseTarget, baseGroups, baseAnalysisAvailable, baseDigests);
            baseSources = baseCapture.sources;
            baseEvidence = baseCapture.evidence;
        }
        else {
            baseDigestsPost = baseDigests;
        }
        const headEntries = head.entries;
        const baseEntries = entriesOf(baseGroups);
        const provenance = {
            head: scanProvenance(spec.doctors, head.analysisAvailable, head.digests),
            base: scanProvenance(spec.doctors, baseAnalysisAvailable, baseDigestsPost),
        };
        const comparable = comparableScans(provenance.base, provenance.head);
        // A changed doctor between the two executions refuses continuity
        // outright — every head occurrence added, every base occurrence
        // absent — instead of guessing movement through a changed detector.
        // The pre-scan digests make this verdict trustworthy: each side
        // describes the bytes that were about to run when it ran.
        let cmp;
        if (comparable) {
            invalidateChangedFiles(head, spec.targetDir);
            cmp = compareOccurrences(baseEvidence.occurrences, head.evidence.occurrences);
        }
        else {
            cmp = {
                pairs: [],
                addedIndices: headEntries.map((_, i) => i),
                absentIndices: baseEntries.map((_, i) => i),
                ambiguous: 0,
                stale: 0,
                lineScoped: 0,
            };
        }
        return {
            base: baseRef,
            baseSha,
            headSha,
            headDirty,
            added: joinFindings(headEntries, cmp.addedIndices),
            continuing: cmp.pairs.length,
            noLongerDetected: joinFindings(baseEntries, cmp.absentIndices),
            contextFallback: cmp.pairs.filter(p => p.contextFallback).length,
            ambiguous: cmp.ambiguous,
            stale: cmp.stale,
            lineScoped: cmp.lineScoped,
            unreadable: baseEvidence.unreadableFiles.length + head.evidence.unreadableFiles.length,
            contextUnavailable: baseEvidence.contextUnavailableFiles.length + head.evidence.contextUnavailableFiles.length,
            identitySchema: IDENTITY_SCHEMA_VERSION,
            provenance: { ...provenance, comparable },
        };
    }
    finally {
        git(["worktree", "remove", "--force", worktree], repoRoot);
        fs.rmSync(worktree, { recursive: true, force: true });
    }
}
