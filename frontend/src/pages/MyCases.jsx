import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/SectionHeader";
import CaseCard from "@/components/CaseCard";
import EmptyState from "@/components/EmptyState";
import { Folder, Plus, FileText, Trash2, ArrowRight, CheckCircle2 } from "lucide-react";
import { CASES, OBSERVATIONS } from "@/lib/mockData";
import { getDrafts, deleteDraft } from "@/lib/draftsStore";
import { getL2ResolvedCases, L2_CASES_UPDATED_EVENT } from "@/lib/l2ActiveCasesStore";
import { getAccessToken, listCases } from "@/lib/api";
import { useRealtimeDomain } from "@/lib/realtime";

const isActive = (c) => c.status !== "resolved" && !c.resolvedByL3;

const draftSummary = (draft) => {
    const obs = (draft.form?.observations || [])
        .map((id) => OBSERVATIONS.find((o) => o.id === id)?.label)
        .filter(Boolean);
    if (obs.length) return obs.slice(0, 2).join(", ");
    return draft.form?.area || draft.form?.location || "Untitled draft";
};

function ResolvedCaseCard({ c }) {
    return (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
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
    );
}

export default function MyCases() {
    const [tab, setTab] = useState("active");
    const [drafts, setDrafts] = useState([]);
    const [resolvedFromStore, setResolvedFromStore] = useState([]);
    const [backendCases, setBackendCases] = useState(() => getAccessToken() ? [] : null);
    const navigate = useNavigate();

    const online = Boolean(getAccessToken());
    const reloadCases = React.useCallback(() => {
        if (!online) {
            setBackendCases(null);
            return;
        }
        listCases().then((rows) => setBackendCases(rows)).catch(() => setBackendCases([]));
    }, [online]);

    useEffect(() => {
        let active = true;
        if (online) {
            listCases().then((rows) => { if (active) setBackendCases(rows); }).catch(() => { if (active) setBackendCases([]); });
        } else {
            setBackendCases(null);
        }
        const sync = () => {
            setDrafts(getDrafts());
            setResolvedFromStore(online ? [] : getL2ResolvedCases());
        };
        sync();
        window.addEventListener(L2_CASES_UPDATED_EVENT, sync);
        return () => { active = false; window.removeEventListener(L2_CASES_UPDATED_EVENT, sync); };
    }, [tab, online]);

    useRealtimeDomain(["cases", "notifications"], reloadCases, { enabled: online });

    const resolvedList = useMemo(() => {
        const storeIds = new Set(resolvedFromStore.map((c) => c.id));
        const source = backendCases || CASES;
        const staticResolved = source.filter((c) => !isActive(c) && !storeIds.has(c.id));
        return [...resolvedFromStore, ...staticResolved];
    }, [resolvedFromStore, backendCases]);

    const activeList = useMemo(() => {
        const resolvedIds = new Set(resolvedList.map((c) => c.id));
        return (backendCases || CASES).filter((c) => isActive(c) && !resolvedIds.has(c.id));
    }, [resolvedList, backendCases]);

    const list = useMemo(() => {
        if (tab === "active") return activeList;
        if (tab === "resolved") return resolvedList;
        return [];
    }, [tab, activeList, resolvedList]);

    const removeDraft = (id) => {
        deleteDraft(id);
        setDrafts(getDrafts());
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-6 sm:space-y-8">
            <PageHeader
                eyebrow="Your reports"
                title="My Cases"
                description="Every report you submit is tracked here through review, verification, response and outcome."
                right={
                    <button
                        type="button"
                        onClick={() => navigate("/report")}
                        data-testid="my-cases-report-btn"
                        className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium transition-colors active:scale-[0.97]"
                    >
                        <Plus className="h-4 w-4" /> New Report
                    </button>
                }
            />

            <Tabs value={tab} onValueChange={setTab} className="w-full">
                <TabsList className="bg-card border border-border rounded-xl p-1 h-auto w-full sm:w-auto">
                    <TabsTrigger
                        value="active"
                        data-testid="tab-active"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Active
                    </TabsTrigger>
                    <TabsTrigger
                        value="resolved"
                        data-testid="tab-resolved"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm"
                    >
                        Resolved
                    </TabsTrigger>
                    <TabsTrigger
                        value="drafts"
                        data-testid="tab-drafts"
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
                                        data-testid={`resume-draft-${d.id}`}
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
                                        data-testid={`delete-draft-${d.id}`}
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
            ) : tab === "resolved" ? (
                <div className="grid grid-cols-1 gap-4">
                    {list.length ? (
                        list.map((c) =>
                            c.verdict || c.outcomeBy || c.resolvedByL3 ? (
                                <ResolvedCaseCard key={c.id} c={c} />
                            ) : (
                                <CaseCard key={c.id} caseItem={c} />
                            )
                        )
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={Folder}
                                title="No resolved cases yet"
                                description="Cases that are fully resolved will appear here for your records."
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
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {list.length ? (
                        list.map((c) => <CaseCard key={c.id} caseItem={c} />)
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={Folder}
                                title="No active cases"
                                description="When you submit a report, it will show up here while it's being reviewed and responded to."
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
            )}
        </div>
    );
}
