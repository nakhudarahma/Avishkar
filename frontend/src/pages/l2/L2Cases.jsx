import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/SectionHeader";
import CaseCard from "@/components/CaseCard";
import EmptyState from "@/components/EmptyState";
import { Folder, FileText, Trash2, ArrowRight, Plus, CheckCircle2 } from "lucide-react";
import { L2_CASES } from "@/lib/roleData";
import { OBSERVATIONS } from "@/lib/mockData";
import { getDrafts, deleteDraft } from "@/lib/draftsStore";
import { getL2ResolvedCases, L2_CASES_UPDATED_EVENT } from "@/lib/l2ActiveCasesStore";
import { getAccessToken, listCases } from "@/lib/api";

const draftSummary = (draft) => {
    const obs = (draft.form?.observations || [])
        .map((id) => OBSERVATIONS.find((o) => o.id === id)?.label)
        .filter(Boolean);
    if (obs.length) return obs.slice(0, 2).join(", ");
    return draft.form?.area || draft.form?.location || "Untitled draft";
};

export default function L2Cases() {
    const navigate = useNavigate();
    const [tab, setTab] = useState("assisted");
    const [drafts, setDrafts] = useState([]);
    const [resolvedCases, setResolvedCases] = useState([]);
    const online = Boolean(getAccessToken());
    const [backendCases, setBackendCases] = useState(() => online ? [] : null);

    useEffect(() => {
        let active = true;
        if (online) {
            listCases().then((rows) => { if (active) setBackendCases(rows); }).catch(() => { if (active) setBackendCases([]); });
        } else setBackendCases(null);
        const sync = () => {
            setDrafts(getDrafts());
            setResolvedCases(online ? [] : getL2ResolvedCases());
        };
        sync();
        window.addEventListener(L2_CASES_UPDATED_EVENT, sync);
        return () => { active = false; window.removeEventListener(L2_CASES_UPDATED_EVENT, sync); };
    }, [tab, online]);

    // TODO: BACKEND: a case moves to My Cases → Completed only when the Level 3 professional submits "Confirm outcome" with a verdict and a required outcome note. Level 1 and Level 2 can never move a case to Completed.
    const list = online
        ? tab === "completed" ? (backendCases || []).filter((c) => c.status === "resolved")
            : tab === "assisted" ? (backendCases || []).filter((c) => c.status !== "resolved") : []
        : tab === "completed" ? resolvedCases : (L2_CASES[tab] ?? []);

    const removeDraft = (id) => {
        deleteDraft(id);
        setDrafts(getDrafts());
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Level 2"
                title="My Cases"
                description="Cases you have reported, assisted with, or completed."
            />

            <Tabs value={tab} onValueChange={setTab} className="w-full">
                <TabsList className="bg-card border border-border rounded-xl p-1 h-auto w-full sm:w-auto flex-wrap">
                    <TabsTrigger
                        value="reported"
                        data-testid="l2-tab-reported"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Reported
                    </TabsTrigger>
                    <TabsTrigger
                        value="assisted"
                        data-testid="l2-tab-assisted"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Assisted
                    </TabsTrigger>
                    <TabsTrigger
                        value="completed"
                        data-testid="l2-tab-completed"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Completed
                    </TabsTrigger>
                    <TabsTrigger
                        value="drafts"
                        data-testid="l2-tab-drafts"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Drafts{drafts.length ? ` (${drafts.length})` : ""}
                    </TabsTrigger>
                </TabsList>
            </Tabs>

            {tab === "drafts" ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {drafts.length ? (
                        drafts.map((d) => (
                            <div
                                key={d.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => navigate(`/report?draft=${d.id}`)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        navigate(`/report?draft=${d.id}`);
                                    }
                                }}
                                className="rounded-xl border border-border bg-card p-4 sm:p-5 flex flex-col gap-3 cursor-pointer hover:border-primary/40 hover:shadow-soft transition-all"
                            >
                                <div className="flex items-start gap-3">
                                    <span className="grid place-items-center h-9 w-9 rounded-lg bg-soft-teal text-primary shrink-0">
                                        <FileText className="h-4 w-4" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-sm font-semibold text-foreground truncate">
                                            {draftSummary(d)}
                                        </div>
                                        <div className="text-xs text-muted mt-0.5">
                                            Step {(d.step || 1)} of 6 · Saved{" "}
                                            {d.updatedAt ? new Date(d.updatedAt).toLocaleString() : "recently"}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 pt-1">
                                    <Link
                                        to={`/report?draft=${d.id}`}
                                        onClick={(e) => e.stopPropagation()}
                                        data-testid={`l2-resume-draft-${d.id}`}
                                        className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium transition-colors"
                                    >
                                        Continue <ArrowRight className="h-3.5 w-3.5" />
                                    </Link>
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            removeDraft(d.id);
                                        }}
                                        data-testid={`l2-delete-draft-${d.id}`}
                                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card hover:bg-accent text-secondary hover:text-foreground px-3 py-2 text-sm transition-colors"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" /> Delete
                                    </button>
                                </div>
                            </div>
                        ))
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={FileText}
                                title="No drafts"
                                description="Save a report in progress and it will appear here so you can finish it later."
                                action={
                                    <Link
                                        to="/report"
                                        className="inline-flex items-center gap-2 rounded-full bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary-hover"
                                    >
                                        <Plus className="h-4 w-4" /> Report a concern
                                    </Link>
                                }
                            />
                        </div>
                    )}
                </div>
            ) : tab === "completed" ? (
                <div className="grid grid-cols-1 gap-4">
                    {list.length ? (
                        list.map((c) => (
                            <div
                                key={c.id}
                                className="rounded-2xl border border-border bg-card p-5 space-y-3"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                                            Case {c.id}
                                        </div>
                                        <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                                            {c.concern}
                                        </h3>
                                        <div className="text-sm text-secondary mt-0.5">
                                            {c.area}
                                        </div>
                                    </div>
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-verified/30 bg-verified/10 text-verified text-[11px] font-medium shrink-0">
                                        <CheckCircle2 className="h-3.5 w-3.5" /> Resolved
                                    </span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                                    <div>
                                        <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Verdict</div>
                                        <div className="text-foreground mt-0.5">{c.verdict || "—"}</div>
                                    </div>
                                    <div>
                                        <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Completed by</div>
                                        <div className="text-foreground mt-0.5">{c.outcomeBy || "Level 3 professional"}</div>
                                        <div className="text-xs text-muted">{c.outcomeAt || c.completedAt || ""}</div>
                                    </div>
                                </div>
                                <div className="rounded-xl border border-border bg-background p-3">
                                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold mb-1">Outcome note</div>
                                    <p className="text-sm text-secondary">{c.outcomeNote || "—"}</p>
                                </div>
                            </div>
                        ))
                    ) : (
                        <EmptyState
                            icon={CheckCircle2}
                            title="No completed cases yet"
                            description="Cases resolved by a Level 3 professional or NGO will appear here once their outcome is confirmed."
                        />
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {list.length ? (
                        list.map((c) => <CaseCard key={c.id} caseItem={c} />)
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={Folder}
                                title="Nothing here yet"
                                description="Cases you handle will appear under this tab."
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
