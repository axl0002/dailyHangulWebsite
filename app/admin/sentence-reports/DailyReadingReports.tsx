"use client";

import { useEffect, useRef, useState } from "react";
import { refreshQueueCounts } from "../components/queue-counts";
import { supabase } from "@/lib/supabase";

export type ReadingKind = "sentence" | "story";

type ReadingReport = {
    id: string;
    user_id: string;
    content_id: number;
    content_date: string;
    title: string | null;
    content_text: string;
    pronunciation: string | null;
    english: string;
    audio_url: string | null;
    slot: number | null;
    bucket_key: string | null;
    issue_type: string;
    created_at: string;
};

const pageSize = 50;
const columns = "id,user_id,content_id,content_date,title,content_text,pronunciation,english,audio_url,slot,bucket_key,issue_type,created_at";

function issueLabel(issue: string, language: string, kind: ReadingKind) {
    switch (issue) {
        case "language": return `${language} ${kind} is unnatural or has an error`;
        case "english": return "Issue with English translation";
        case "mismatched_audio": return `Audio does not match ${kind}`;
        case "other": return "Other";
        default: return issue;
    }
}

export default function DailyReadingReports({ kind, language }: { kind: ReadingKind; language: string }) {
    const [page, setPage] = useState(0);
    const [reload, setReload] = useState(0);
    const [reports, setReports] = useState<ReadingReport[]>([]);
    const [users, setUsers] = useState<Record<string, { email: string | null; timezone: string | null }>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [hasMore, setHasMore] = useState(false);
    const [removing, setRemoving] = useState<string | null>(null);
    const pending = useRef(false);
    const mounted = useRef(false);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    useEffect(() => {
        let current = true;
        async function load() {
            setLoading(true);
            setError("");
            try {
                const start = page * pageSize;
                const reportResult = await supabase.from("daily_reading_reports")
                    .select(columns).eq("kind", kind)
                    .order("created_at", { ascending: false }).order("id")
                    .range(start, start + pageSize);
                if (!current) return;
                if (reportResult.error) throw reportResult.error;
                const rows: ReadingReport[] = reportResult.data ?? [];
                const visible = rows.slice(0, pageSize);
                const userIds = [...new Set(visible.map(report => report.user_id))];
                const profileResult = userIds.length === 0 ? null : await supabase.from("profiles")
                    .select("id, email, timezone").in("id", userIds);
                if (!current) return;
                setUsers(Object.fromEntries((profileResult?.data ?? []).map(profile => [profile.id, profile])));
                setReports(visible);
                setHasMore(rows.length > pageSize);
                if (visible.length === 0 && page > 0) setPage(page - 1);
            } catch {
                if (current) setError("Could not load daily reading reports.");
            } finally {
                if (current) setLoading(false);
            }
        }
        void load();
        return () => { current = false; };
    }, [kind, page, reload]);

    async function remove(report: ReadingReport) {
        if (pending.current || !window.confirm("Delete this report from the queue?")) return;
        pending.current = true;
        setRemoving(report.id);
        try {
            const { data, error } = await supabase.from("daily_reading_reports")
                .delete().eq("id", report.id).eq("kind", kind).select("id").maybeSingle();
            if (error) throw error;
            if (!data) throw new Error("This report is no longer available.");
            refreshQueueCounts();
            if (!mounted.current) return;
            window.alert("Report deleted successfully.");
            setReload(value => value + 1);
        } catch (error) {
            if (mounted.current) {
                window.alert(error instanceof Error ? error.message : "Could not delete the report. Please try again.");
            }
        } finally {
            pending.current = false;
            if (mounted.current) setRemoving(null);
        }
    }

    if (loading) return <div className="p-6" role="status">Loading reports...</div>;
    if (error) return <div role="alert" className="p-6">{error}{" "}
        <button type="button" className="underline" onClick={() => setReload(value => value + 1)}>Retry</button>
    </div>;

    return <>
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                    <tr>
                        {["Reporter", "Reading", "Issue", "Reported", "Actions"].map(label =>
                            <th key={label} scope="col" className="px-4 py-3">{label}</th>)}
                    </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                    {reports.map(report => <tr key={report.id}>
                        <td className="px-4 py-3">
                            <div>{users[report.user_id]?.email ?? report.user_id}</div>
                            {users[report.user_id]?.timezone && <div className="text-xs text-gray-500">{users[report.user_id].timezone}</div>}
                        </td>
                        <td className="space-y-1 px-4 py-3">
                            <div className="text-xs text-gray-500">
                                {[report.content_date, report.slot == null ? report.bucket_key : `Slot ${report.slot}`, `#${report.content_id}`].filter(Boolean).join(" · ")}
                            </div>
                            {report.title && <div className="font-bold">{report.title}</div>}
                            <div className="whitespace-pre-wrap font-semibold">{report.content_text}</div>
                            {report.pronunciation && <div className="italic text-gray-600">{report.pronunciation}</div>}
                            <div className="whitespace-pre-wrap text-gray-500">{report.english}</div>
                            {report.audio_url && <audio
                                aria-label={`Audio for ${kind} ${report.content_id}`}
                                controls preload="none" src={report.audio_url}
                                onPlay={event => {
                                    const player = event.currentTarget;
                                    player.closest("table")?.querySelectorAll("audio").forEach(other => {
                                        if (other !== player) other.pause();
                                    });
                                }}
                            />}
                        </td>
                        <td className="px-4 py-3">{issueLabel(report.issue_type, language, kind)}</td>
                        <td className="whitespace-nowrap px-4 py-3">{new Date(report.created_at).toLocaleString()}</td>
                        <td className="px-4 py-3">
                            <button type="button" className="text-red-700 hover:underline disabled:opacity-50"
                                disabled={removing !== null} onClick={() => void remove(report)}>
                                {removing === report.id ? "Deleting..." : "Delete Report"}
                            </button>
                        </td>
                    </tr>)}
                    {reports.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-gray-500">No reports found.</td></tr>}
                </tbody>
            </table>
        </div>
        {(page > 0 || hasMore) && <nav aria-label="Daily reading report pages" className="mt-4 flex items-center justify-end gap-4 text-sm">
            <button type="button" className="disabled:opacity-50" disabled={page === 0 || removing !== null} onClick={() => setPage(value => value - 1)}>Previous</button>
            <span>Page {page + 1}</span>
            <button type="button" className="disabled:opacity-50" disabled={!hasMore || removing !== null} onClick={() => setPage(value => value + 1)}>Next</button>
        </nav>}
    </>;
}
