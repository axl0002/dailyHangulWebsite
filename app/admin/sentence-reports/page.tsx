"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import DailyReadingReports, { type ReadingKind } from "./DailyReadingReports";
import { useQueueCounts, refreshQueueCounts } from "../components/queue-counts";
import CharacterEditModal, { Character } from "../components/CharacterEditModal";

// Register-aware reports (app build 42+) append ' [formal|standard|informal]'
// to the reported text, and the text itself may be a variant row's korean
// (example_sentence_variants) rather than a base sentence.
const REGISTER_RE = /^([\s\S]*) \[(formal|standard|informal)\]$/;
const reportedText = (s: string) => {
    const m = s.match(REGISTER_RE);
    return m ? m[1] : s;
};
const reportedRegister = (s: string) => {
    const m = s.match(REGISTER_RE);
    return m ? m[2] : null;
};

type SentenceReport = {
    id: string;
    created_at: string;
    user_id: string;
    character_id: number | null;
    character_content: string;
    sentence_korean: string;
    sentence_english: string | null;
    issue_type: string;
    characters: {
        meaning: string | null;
        romanization: string | null;
        category: string | null;
    } | null;
};

type SortField = keyof SentenceReport;
type SortOrder = 'asc' | 'desc';

type ReportingUser = {
    email: string | null;
    timezone: string | null;
};

const sources = [
    ["example", "Example Sentences", "examples"],
    ["sentence", "Daily Sentences", "sentences"],
    ["story", "Daily Stories", "stories"],
] as const;

export default function SentenceReportsPage() {
    const [source, setSource] = useState<"example" | ReadingKind>("example");
    const counts = useQueueCounts();
    return <>
        <h1 className="mb-6 text-2xl font-bold">Sentence Reports</h1>
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Report source">
            {sources.map(([value, label, key]) => (
                <button key={value} type="button" aria-pressed={source === value}
                    className={`rounded-md border px-3 py-2 text-sm ${source === value ? "border-gray-900 bg-gray-900 text-white" : "border-gray-200 bg-white text-gray-700"}`}
                    onClick={() => setSource(value)}>
                    {label}{counts[key] !== undefined && ` (${counts[key]})`}
                </button>
            ))}
        </div>
        {source === "example" ? <ExampleSentenceReports /> :
            <DailyReadingReports key={source} kind={source} language="Korean" />}
    </>;
}

// Keep the Korean text and profile lookups bounded as the queue grows.
const pageSize = 25;

function ExampleSentenceReports() {
    const [page, setPage] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [reload, setReload] = useState(0);
    const [reports, setReports] = useState<SentenceReport[]>([]);
    const [usersById, setUsersById] = useState<Record<string, ReportingUser>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Sorting
    const [sortField, setSortField] = useState<SortField>('created_at');
    const [sortOrder, setSortOrder] = useState<SortOrder>('desc');

    // Column Visibility
    const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>({
        user: false,
        word: true,
        category: true,
        sentence: true,
        issue_type: true,
        created_at: false,
        actions: true,
    });

    // Editing
    const [editingCharacter, setEditingCharacter] = useState<Character | null>(null);
    const [showModal, setShowModal] = useState(false);

    // Audio playback — one URL per (korean, speed).
    type SpeedUrls = { slow: string | null; normal: string | null; fast: string | null };
    const [audioByKorean, setAudioByKorean] = useState<Record<string, SpeedUrls>>({});
    const [romanizationByKorean, setRomanizationByKorean] = useState<Record<string, string | null>>({});
    const [playingKey, setPlayingKey] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const fetchReports = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            let query = supabase
                .from("sentence_reports")
                .select("*, characters(meaning, romanization, category)");

            if (sortField) {
                query = query.order(sortField, { ascending: sortOrder === 'asc' });
            } else {
                query = query.order('created_at', { ascending: false });
            }

            const start = page * pageSize;
            const { data, error } = await query.order("id").range(start, start + pageSize);

            if (error) throw error;

            const loadedReports = (data ?? []).slice(0, pageSize);
            setHasMore((data?.length ?? 0) > pageSize);
            if (!loadedReports.length && page > 0) {
                setPage(page - 1);
                return;
            }
            setReports(loadedReports);

            const uniqueKorean = Array.from(
                new Set(
                    loadedReports
                        .map((r: SentenceReport) => r.sentence_korean)
                        .filter((s: string | null | undefined): s is string => !!s)
                        .map(reportedText)
                )
            );

            if (uniqueKorean.length > 0) {
                // The reported text may be a base sentence OR a register
                // variant (example_sentence_variants) — check both stores.
                const [baseRes, variantRes] = await Promise.all([
                    supabase
                        .from("example_sentences")
                        .select("korean, romanization, audio_url, audio_url_normal, audio_url_slow")
                        .in("korean", uniqueKorean),
                    supabase
                        .from("example_sentence_variants")
                        .select("korean, romanization, audio_url, audio_url_normal, audio_url_slow")
                        .in("korean", uniqueKorean),
                ]);
                if (baseRes.error) throw baseRes.error;
                if (variantRes.error) throw variantRes.error;

                const audioMap: Record<string, SpeedUrls> = {};
                const romanMap: Record<string, string | null> = {};
                for (const s of [...(baseRes.data || []), ...(variantRes.data || [])]) {
                    if (s.korean) {
                        audioMap[s.korean] = {
                            slow: s.audio_url_slow ?? null,
                            normal: s.audio_url_normal ?? null,
                            fast: s.audio_url ?? null,
                        };
                        romanMap[s.korean] = s.romanization ?? null;
                    }
                }
                setAudioByKorean(audioMap);
                setRomanizationByKorean(romanMap);
            } else {
                setAudioByKorean({});
                setRomanizationByKorean({});
            }

            const userIds = Array.from(
                new Set(
                    loadedReports
                        .map((r: SentenceReport) => r.user_id)
                        .filter((id: string | null | undefined): id is string => !!id)
                )
            );

            if (userIds.length > 0) {
                const { data: profileData, error: profileError } = await supabase
                    .from("profiles")
                    .select("id, email, timezone")
                    .in("id", userIds);

                if (profileError) throw profileError;

                const userMap: Record<string, ReportingUser> = {};
                for (const p of profileData || []) {
                    userMap[p.id] = { email: p.email ?? null, timezone: p.timezone ?? null };
                }
                setUsersById(userMap);
            } else {
                setUsersById({});
            }
        } catch (err: unknown) {
            console.error("sentence_reports fetch failed:", err);
            const message =
                err instanceof Error
                    ? err.message
                    : typeof err === "object" && err !== null
                        ? JSON.stringify(err, null, 2)
                        : String(err);
            setError(message);
        } finally {
            setLoading(false);
        }
    }, [page, sortField, sortOrder]);

    const handlePlayAudio = (key: string, audioUrl: string | null | undefined) => {
        if (!audioUrl) return;

        if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current = null;
        }

        if (playingKey === key) {
            setPlayingKey(null);
            return;
        }

        const audio = new Audio(audioUrl);
        audioRef.current = audio;
        setPlayingKey(key);
        audio.addEventListener("ended", () => setPlayingKey(null));
        audio.addEventListener("error", () => setPlayingKey(null));
        audio.play().catch(() => setPlayingKey(null));
    };

    const SPEEDS = [
        { id: "slow" as const, label: "S", title: "Slow" },
        { id: "normal" as const, label: "N", title: "Normal" },
        { id: "fast" as const, label: "F", title: "Fast" },
    ];

    useEffect(() => {
        return () => {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        fetchReports();
    }, [fetchReports, reload]);

    const handleSort = (field: SortField) => {
        setPage(0);
        if (sortField === field) {
            setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortOrder('asc');
        }
    };

    const toggleColumn = (key: string) => {
        setVisibleColumns(prev => ({ ...prev, [key]: !prev[key] }));
    };

    const handleEditClick = async (characterId: number) => {
        try {
            const { data, error } = await supabase
                .from("characters")
                .select("*")
                .eq("id", characterId)
                .single();

            if (error) throw error;
            if (data) {
                setEditingCharacter(data);
                setShowModal(true);
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Unknown error";
            alert("Error fetching word details: " + message);
        }
    };

    const handleDeleteCharacter = async (characterId: number, characterContent: string) => {
        if (!window.confirm(`Are you sure you want to delete the WORD "${characterContent}"? \n\n⚠️ This will delete the word AND this report.\n⚠️ This action cannot be undone.`)) {
            return;
        }

        try {
            // Database is set to CASCADE delete related reports automatically
            const { data, error } = await supabase
                .from("characters")
                .delete()
                .eq("id", characterId)
                .select("id").single();

            if (error || !data) throw new Error("Could not delete this word.");

            refreshQueueCounts();
            alert("Word and associated reports deleted successfully.");
            setReload(value => value + 1);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Unknown error";
            alert("Error deleting char: " + message);
        }
    };

    const handleDeleteReport = async (reportId: string) => {
        if (!window.confirm("Are you sure you want to delete ONLY this report? The word will remain unchanged.")) {
            return;
        }

        try {
            const { data, error } = await supabase
                .from("sentence_reports")
                .delete()
                .eq("id", reportId)
                .select("id").single();

            if (error || !data) throw new Error("Could not delete this report.");

            refreshQueueCounts();
            alert("Report deleted successfully.");
            setReload(value => value + 1);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Unknown error";
            alert("Error deleting report: " + message);
        }
    };

    const handleCloseModal = () => {
        setEditingCharacter(null);
        setShowModal(false);
    };

    const handleSave = () => {
        handleCloseModal();
        // Optionally refresh reports if character data is shown there?
        // The report stores static snapshots of some data usually, but here character_content might be dynamic if joined, 
        // but report schema has it as a field.
        // If we edited the character, the report might still show old data unless we refetch or unless report joins.
        // Given the report has `character_content` field, it's likely a snapshot or view.
        // For now, just close modal.
        fetchReports();
    };

    if (loading) return <div className="p-6">Loading reports...</div>;
    if (error) return <div className="p-6 text-red-500">Error: {error}</div>;

    return (
        <div>
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
                {/* Column Toggles */}
                <div className="flex flex-wrap gap-2 items-center justify-end w-full">
                    <span className="text-xs text-gray-500 mr-1 font-semibold uppercase tracking-wide">Columns:</span>
                    {Object.keys(visibleColumns).map(key => (
                        <button
                            key={key}
                            onClick={() => toggleColumn(key)}
                            className={`px-3 py-1 text-xs font-medium rounded-full border transition-all capitalize ${visibleColumns[key]
                                ? "bg-black text-white border-black shadow-sm"
                                : "bg-white text-gray-400 border-gray-200 hover:border-gray-300 hover:text-gray-600"
                                }`}
                        >
                            {key.replace('_', ' ')}
                        </button>
                    ))}
                </div>
            </div>

            <div className="bg-white shadow-md rounded-lg overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                        <tr>
                            {visibleColumns.user && (
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                    User
                                </th>
                            )}
                            {visibleColumns.word && (
                                <th onClick={() => handleSort('character_content')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100">
                                    Word {sortField === 'character_content' && (sortOrder === 'asc' ? '↑' : '↓')}
                                </th>
                            )}
                            {visibleColumns.category && (
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                    Category
                                </th>
                            )}
                            {visibleColumns.sentence && (
                                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                    Reported Sentence
                                </th>
                            )}
                            {visibleColumns.issue_type && (
                                <th onClick={() => handleSort('issue_type')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100">
                                    Issue Type {sortField === 'issue_type' && (sortOrder === 'asc' ? '↑' : '↓')}
                                </th>
                            )}
                            {visibleColumns.created_at && (
                                <th onClick={() => handleSort('created_at')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100">
                                    Created At {sortField === 'created_at' && (sortOrder === 'asc' ? '↑' : '↓')}
                                </th>
                            )}
                            {visibleColumns.actions && (
                                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                                    Actions
                                </th>
                            )}
                        </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                        {reports.map((report) => (
                            <tr key={report.id}>
                                {visibleColumns.user && (
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {report.user_id ? (
                                            <div className="flex flex-col">
                                                <span className="text-gray-800">{usersById[report.user_id]?.email || 'Unknown email'}</span>
                                                <span className="text-xs text-gray-500">{usersById[report.user_id]?.timezone || 'No timezone'}</span>
                                                <span className="text-xs text-gray-400 font-mono mt-1">ID: {report.user_id}</span>
                                            </div>
                                        ) : (
                                            <span className="text-gray-400">N/A</span>
                                        )}
                                    </td>
                                )}
                                {visibleColumns.word && (
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="flex flex-col">
                                            <span className="text-lg font-bold text-gray-900">{report.character_content}</span>
                                            {report.characters?.romanization && (
                                                <span className="text-xs italic text-gray-600">
                                                    {report.characters.romanization}
                                                </span>
                                            )}
                                            {report.characters?.meaning && (
                                                <span className="text-xs text-gray-500 max-w-[150px] truncate" title={report.characters.meaning}>
                                                    {report.characters.meaning}
                                                </span>
                                            )}
                                            <span className="text-xs text-gray-400 font-mono mt-1">ID: {report.character_id}</span>
                                        </div>
                                    </td>
                                )}
                                {visibleColumns.category && (
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        {report.characters?.category && (
                                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                                                {report.characters.category}
                                            </span>
                                        )}
                                    </td>
                                )}
                                {visibleColumns.sentence && (
                                    <td className="px-6 py-4 text-sm text-gray-500 max-w-[400px]">
                                        <div className="space-y-1">
                                            <div className="flex items-center gap-2">
                                                <span className="font-semibold text-gray-800">{reportedText(report.sentence_korean)}</span>
                                                {reportedRegister(report.sentence_korean) && (
                                                    <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-gray-100 border text-gray-500">
                                                        {reportedRegister(report.sentence_korean)}
                                                    </span>
                                                )}
                                                {(() => {
                                                    const urls = audioByKorean[reportedText(report.sentence_korean)];
                                                    return (
                                                        <div className="flex gap-1 shrink-0">
                                                            {SPEEDS.map(({ id, label, title }) => {
                                                                const url = urls?.[id] ?? null;
                                                                const key = `${report.id}:${id}`;
                                                                const active = playingKey === key;
                                                                return (
                                                                    <button
                                                                        key={key}
                                                                        type="button"
                                                                        onClick={() => handlePlayAudio(key, url)}
                                                                        disabled={!url}
                                                                        title={url ? `Play ${title.toLowerCase()}` : `No ${title.toLowerCase()} audio`}
                                                                        className="shrink-0 px-1.5 py-1 rounded-md border bg-white hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-0.5"
                                                                    >
                                                                        {active ? (
                                                                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3 text-gray-700">
                                                                                <path d="M5.5 3.5A1.5 1.5 0 017 5v10a1.5 1.5 0 01-3 0V5a1.5 1.5 0 011.5-1.5zM13 3.5A1.5 1.5 0 0114.5 5v10a1.5 1.5 0 01-3 0V5A1.5 1.5 0 0113 3.5z" />
                                                                            </svg>
                                                                        ) : (
                                                                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3 text-gray-700">
                                                                                <path d="M6.3 2.84A1 1 0 004.8 3.7v12.6a1 1 0 001.5.86l11-6.3a1 1 0 000-1.72l-11-6.3z" />
                                                                            </svg>
                                                                        )}
                                                                        <span className="text-[9px] font-bold text-gray-600 leading-none">{label}</span>
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    );
                                                })()}
                                            </div>
                                            {romanizationByKorean[reportedText(report.sentence_korean)] && (
                                                <div className="italic text-gray-600">{romanizationByKorean[reportedText(report.sentence_korean)]}</div>
                                            )}
                                            <div className="text-gray-500">{report.sentence_english}</div>
                                        </div>
                                    </td>
                                )}
                                {visibleColumns.issue_type && (
                                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-700">
                                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${report.issue_type === 'error' ? 'bg-red-100 text-red-800' :
                                            report.issue_type === 'suggestion' ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-800'
                                            }`}>
                                            {report.issue_type}
                                        </span>
                                    </td>
                                )}
                                {visibleColumns.created_at && (
                                    <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500">
                                        {new Date(report.created_at).toLocaleString()}
                                    </td>
                                )}
                                {visibleColumns.actions && (
                                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                                        <div className="flex flex-col gap-2 items-end">
                                            {report.character_id !== null && (
                                                <button
                                                    onClick={() => handleEditClick(report.character_id!)}
                                                    className="text-indigo-600 hover:text-indigo-900"
                                                >
                                                    Edit Word
                                                </button>
                                            )}
                                            <button
                                                onClick={() => handleDeleteReport(report.id)}
                                                className="text-gray-600 hover:text-gray-900"
                                            >
                                                Delete Report
                                            </button>
                                            {report.character_id !== null && (
                                                <button
                                                    onClick={() => handleDeleteCharacter(report.character_id!, report.character_content)}
                                                    className="text-red-600 hover:text-red-900 font-semibold"
                                                >
                                                    Delete Word
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                )}
                            </tr>
                        ))}
                        {reports.length === 0 && (
                            <tr>
                                <td colSpan={6} className="px-6 py-4 text-center text-sm text-gray-500">
                                    No reports found.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            {(page > 0 || hasMore) && <nav aria-label="Example report pages" className="mt-4 flex items-center justify-end gap-4 text-sm">
                <button type="button" className="disabled:opacity-50" disabled={page === 0} onClick={() => setPage(value => value - 1)}>Previous</button>
                <span>Page {page + 1}</span>
                <button type="button" className="disabled:opacity-50" disabled={!hasMore} onClick={() => setPage(value => value + 1)}>Next</button>
            </nav>}

            {/* Edit Modal */}
            {showModal && editingCharacter && (
                <CharacterEditModal
                    character={editingCharacter}
                    onClose={handleCloseModal}
                    onSave={handleSave}
                />
            )}
        </div>
    );
}
