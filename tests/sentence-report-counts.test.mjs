import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

const compile = file => ts.transpileModule(
    fs.readFileSync(new URL("../app/admin/sentence-reports/" + file, import.meta.url), "utf8"),
    { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }
).outputText;
const page = compile("page.tsx");
const daily = compile("DailyReadingReports.tsx");

function children(node) {
    if (Array.isArray(node)) return node.flatMap(children);
    return node?.props ? [node, ...children(node.props.children)] : [];
}

function text(node) {
    if (Array.isArray(node)) return node.map(text).join("");
    if (node?.props) return text(node.props.children);
    return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

// Render the tab bar and one selected subview with isolated hook state.
async function fixture(source, { counts = {}, fail = false, confirm = true, size = 1 } = {}) {
    const slots = [], calls = [];
    let index = 0, tree, refreshes = 0;
    const hooks = {
        useState(value) {
            const i = index++;
            if (!(i in slots)) slots[i] = value;
            return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
        },
        useRef: current => ({ current }),
        useCallback: fn => fn,
        useEffect: fn => fn(),
    };
    const supabase = { from(table) {
        const call = { table, filters: {} };
        calls.push(call);
        const deleted = () => ({ data: fail ? null : { id: call.filters.id } });
        const query = {
            select: () => query,
            eq: (name, value) => { call.filters[name] = value; return query; },
            order: () => query,
            in: () => ({ data: [] }),
            range(start, end) {
                call.range = [start, end];
                return { data: Array.from({ length: size }, (_, i) => ({
                    id: "report-" + i, character_id: 41, sentence_korean: "안녕하세요 [formal]",
                    content_text: "오늘", user_id: "learner", issue_type: "language",
                })) };
            },
            delete: () => { call.deleting = true; return query; },
            maybeSingle: deleted,
            single: deleted,
        };
        return query;
    } };
    const imports = {
        react: hooks, "react/jsx-runtime": jsx, "@/lib/supabase": { supabase },
        "../components/CharacterEditModal": { default: () => null },
        "../components/queue-counts": {
            useQueueCounts: () => counts, refreshQueueCounts: () => { refreshes++; },
        },
    };
    const load = script => {
        const exports = {};
        vm.runInNewContext(script, { exports, require: name => imports[name], window: { confirm: () => confirm, alert() {} }, alert() {} });
        return exports;
    };
    imports["./DailyReadingReports"] = load(daily);
    const Page = load(page).default;
    const buttons = () => children(tree).filter(e => e.type === "button");
    const click = async label => {
        const button = buttons().find(e => text(e).startsWith(label));
        assert.ok(button, label);
        await button.props.onClick();
        await new Promise(resolve => setImmediate(resolve));
    };
    tree = Page();
    const labels = buttons().map(text);
    await click(source);
    index = 0;
    const view = Page().props.children.at(-1);
    slots.length = 0;
    const render = async () => {
        index = 0;
        tree = view.type(view.props);
        await new Promise(resolve => setImmediate(resolve));
    };
    await render();
    await render();
    return { labels, calls, click, render, buttons, refreshes: () => refreshes };
}

test("report tabs show each available count, including zero, without guessing missing counts", async () => {
    const { labels } = await fixture("Daily Sentences", { counts: { examples: 0, sentences: 23 } });
    assert.deepEqual(labels, ["Example Sentences (0)", "Daily Sentences (23)", "Daily Stories"]);
});

for (const [label, table, kind, pageSize] of [
    ["Example Sentences", "sentence_reports", null, 25],
    ["Daily Sentences", "daily_reading_reports", "sentence", 50],
    ["Daily Stories", "daily_reading_reports", "story", 50],
]) {
    test(label + " reaches later reports and updates counts only after a confirmed delete", async () => {
        const f = await fixture(label, { size: pageSize + 1 });
        assert.equal(f.buttons().filter(b => text(b) === "Delete Report").length, pageSize);
        await f.click("Next");
        await f.render();
        const pageRead = f.calls.filter(c => c.table === table).at(-1);
        assert.deepEqual(pageRead.range, [pageSize, 2 * pageSize]);
        assert.deepEqual(pageRead.filters, kind ? { kind } : {});
        await f.click("Delete Report");
        const removal = f.calls.find(c => c.deleting);
        assert.equal(removal.table, table);
        assert.deepEqual(removal.filters, { ...pageRead.filters, id: "report-0" });
        assert.equal(f.refreshes(), 1);
        const failed = await fixture(label, { fail: true });
        await failed.click("Delete Report");
        assert.equal(failed.refreshes(), 0);
    });
}

test("deleting a word refreshes counts for all cascaded reports, while cancelling changes nothing", async () => {
    for (const confirm of [true, false]) {
        const f = await fixture("Example Sentences", { confirm });
        await f.click("Delete Word");
        assert.equal(f.refreshes(), Number(confirm));
        assert.equal(f.calls.find(c => c.deleting)?.table, confirm ? "characters" : undefined);
    }
});
