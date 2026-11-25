import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/SectionHeader";
import CaseCard from "@/components/CaseCard";
import EmptyState from "@/components/EmptyState";
import { ToneBadge } from "@/components/StatusBadge";
import { Folder, ArrowRight, FileText, Trash2, Plus, CheckCircle2, Clock } from "lucide-react";
import { L1_CASES, L1_REQUESTS } from "@/lib/roleData";
import { OBSERVATIONS } from "@/lib/mockData";
import { api, getAccessToken } from "@/lib/api";
import { getDrafts, deleteDraft } from "@/lib/draftsStore";
import { getL1AssistedHandedOff, L1_ASSIST_UPDATED_EVENT } from "@/lib/l1AssistanceStore";
import { getL2ResolvedCases, L2_CASES_UPDATED_EVENT } from "@/lib/l2ActiveCasesStore";

const draftSummary = (draft) => {
    const obs = (draft.form?.observations || [])
        .map((id) => OBSERVATIONS.find((o) => o.id === id)?.label)
        .filter(Boolean);
    if (obs.length) return obs.slice(0, 2).join(", ");
    return draft.form?.area || draft.form?.location || "Untitled draft";
};

function AssistedHandoffCard({ item }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                        Case {item.caseId || item.id} · Assisted
                    </div>
                    <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                        {item.concern}
                    </h3>
                    <div className="text-sm text-secondary mt-0.5">{item.area}</div>
                </div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-700 text-[11px] font-medium shrink-0">
                    Handed off · case still open
                </span>
            </div>
            {item.needsAttention && (
                <div className="text-xs text-amber-700">Needs attention</div>
            )}
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
            >
                {open ? "Hide details" : "View details"}
            </button>
            {open && (
                <div className="rounded-xl border border-border bg-background p-4 space-y-2">
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Full timeline</div>
                    {(item.timeline || []).length ? (
                        <ol className="space-y-2">
                            {(item.timeline || []).map((e, idx) => (
                                <li key={idx} className="text-xs text-secondary flex gap-2">
                                    <span className="shrink-0 text-muted tabular-nums">{e.at || "—"}</span>
                                    <span>
                                        {e.actor ? <><span className="font-medium text-foreground">{e.actor}</span>{" · "}</> : null}
                                        {e.text}
                                    </span>
                                </li>
                            ))}
                        </ol>
                    ) : (
                        <p className="text-xs text-muted">No timeline entries yet.</p>
                    )}
                    {item.l1HandoverNote && (
                        <div className="text-xs text-secondary pt-1">
                            <span className="font-medium text-foreground">Handover note: </span>
                            {item.l1HandoverNote}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

export default function L1Cases() {
    const navigate = useNavigate();
    const online = Boolean(getAccessToken());
    const [tab, setTab] = useState("pending");
    const [drafts, setDrafts] = useState([]);
    const [handedOff, setHandedOff] = useState([]);
    const [resolvedCases, setResolvedCases] = useState([]);
    const [liveCases, setLiveCases] = useState([]);
    const [liveQueue, setLiveQueue] = useState([]);

    useEffect(() => {
        if (!online) {
            const sync = () => {
                setDrafts(getDrafts());
                setHandedOff(getL1AssistedHandedOff());
                setResolvedCases(getL2ResolvedCases());
            };
            sync();
            window.addEventListener(L1_ASSIST_UPDATED_EVENT, sync);
            window.addEventListener(L2_CASES_UPDATED_EVENT, sync);
            return () => {
                window.removeEventListener(L1_ASSIST_UPDATED_EVENT, sync);
                window.removeEventListener(L2_CASES_UPDATED_EVENT, sync);
            };
        }
        setDrafts(getDrafts());
        let active = true;
        Promise.all([
            api("/cases").catch(() => []),
            api("/responders/queue").catch(() => []),
        ]).then(([casesData, queueData]) => {
            if (!active) return;
            setLiveCases(Array.isArray(casesData) ? casesData : []);
            setLiveQueue(Array.isArray(queueData) ? queueData : []);
        });
        return () => {
            active = false;
        };
    }, [tab, online]);

    const mappedOnlinePending = liveQueue
        .filter((r) => r.status === "OFFERED")
        .map((r) => {
            const c = Array.isArray(r.cases) ? r.cases[0] : r.cases;
            if (!c) return null;
            const urgent = c.emergency_level === "IMMEDIATE";
            return {
                id: c.case_code || r.case_id,
                concern: (c.child_description || "Assistance request").split(/[.!?]/)[0],
                area: c.location_label || "Location withheld",
                date: r.offered_at ? new Date(r.offered_at).toLocaleDateString("en-IN") : "Recently",
                status: urgent ? "emergency" : "offered",
                priority: urgent ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
                isPendingRequest: true,
            };
        })
        .filter(Boolean);

    const mappedOnlineCases = liveCases.map((c) => ({
        id: c.case_code || c.id,
        concern: (c.child_description || "Child welfare concern").split(/[.!?]/)[0],
        area: c.location_label || "Area withheld",
        date: c.created_at ? new Date(c.created_at).toLocaleDateString("en-IN") : "",
        status: (c.status || "under_review").toLowerCase(),
        priority: c.emergency_level === "IMMEDIATE" ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
    }));

    const casesMap = online
        ? {
              pending: mappedOnlinePending,
              assisted: mappedOnlineCases.filter((c) =>
                  ["accepted", "verification", "verified", "needs_support", "org_pending", "intervention", "follow_up"].includes(c.status),
              ),
              reported: mappedOnlineCases.filter((c) =>
                  ["submitted", "pending_routing", "routing", "assigned"].includes(c.status),
              ),
              completed: mappedOnlineCases.filter((c) =>
                  ["closed", "not_verified", "cancelled"].includes(c.status),
              ),
          }
        : {
              pending: L1_REQUESTS.map((r) => ({
                  id: r.id,
                  concern: r.concern,
                  area: r.area,
                  date: r.time,
                  status: r.priority === "urgent" || r.emergency ? "emergency" : "offered",
                  priority: r.priority,
                  isPendingRequest: true,
              })),
              assisted: [...handedOff, ...(L1_CASES.assisted || [])],
              reported: L1_CASES.reported || [],
              completed: L1_CASES.completed || [],
          };

    const completedFromStore = online ? [] : resolvedCases;
    const staticCompleted = (casesMap.completed || []).filter(
        (c) => !completedFromStore.some((r) => r.id === c.id)
    );
    const completedList = [...completedFromStore, ...staticCompleted];
    const list = tab === "completed" ? completedList : (casesMap[tab] ?? []);

    const removeDraft = (id) => {
        deleteDraft(id);
        setDrafts(getDrafts());
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Level 1"
                title="My Cases"
                description="Overview of your pending assistance requests, active assists, reported cases, and completed outcomes."
            />

            <Tabs value={tab} onValueChange={setTab} className="w-full">
                <TabsList className="bg-card border border-border rounded-xl p-1 h-auto w-full sm:w-auto flex-wrap">
                    <TabsTrigger
                        value="pending"
                        data-testid="l1-tab-pending"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm font-medium"
                    >
                        Pending Requests ({casesMap.pending.length})
                    </TabsTrigger>
                    <TabsTrigger
                        value="assisted"
                        data-testid="l1-tab-assisted"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm font-medium"
                    >
                        Assisted ({casesMap.assisted.length})
                    </TabsTrigger>
                    <TabsTrigger
                        value="reported"
                        data-testid="l1-tab-reported"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm font-medium"
                    >
                        Reported ({casesMap.reported.length})
                    </TabsTrigger>
                    <TabsTrigger
                        value="completed"
                        data-testid="l1-tab-completed"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm font-medium"
                    >
                        Completed ({completedList.length})
                    </TabsTrigger>
                    <TabsTrigger
                        value="drafts"
                        data-testid="l1-tab-drafts"
                        className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm font-medium"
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
                                        data-testid={`l1-resume-draft-${d.id}`}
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
                                        data-testid={`l1-delete-draft-${d.id}`}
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
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {list.length ? (
                        list.map((c) =>
                            c.isPendingRequest ? (
                                <div
                                    key={c.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => navigate("/l1/requests")}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            navigate("/l1/requests");
                                        }
                                    }}
                                    className="rounded-2xl border border-border bg-card p-5 space-y-4 flex flex-col justify-between cursor-pointer hover:border-primary/40 hover:shadow-soft transition-all"
                                >
                                    <div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                                                Offered Request · {c.id}
                                            </span>
                                            <ToneBadge
                                                tone={c.priority === "urgent" ? "emergency" : "pending"}
                                            >
                                                {c.priority}
                                            </ToneBadge>
                                        </div>
                                        <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                                            {c.concern}
                                        </h3>
                                        <div className="text-xs text-muted mt-1">
                                            {c.area} · Received {c.date}
                                        </div>
                                    </div>
                                    <div className="pt-2">
                                        <Link
                                            to="/l1/requests"
                                            onClick={(e) => e.stopPropagation()}
                                            className="inline-flex items-center justify-center gap-2 w-full rounded-full bg-primary hover:bg-primary-hover text-primary-foreground py-2 text-xs font-medium transition-colors"
                                        >
                                            View & Respond <ArrowRight className="h-3.5 w-3.5" />
                                        </Link>
                                    </div>
                                </div>
                            ) : c.l1HandedOff ? (
                                <AssistedHandoffCard key={c.id || c.caseId} item={c} />
                            ) : tab === "completed" && (c.verdict || c.outcomeBy || c.resolvedByL3) ? (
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
                            ) : (
                                <CaseCard key={c.id} caseItem={c} />
                            )
                        )
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={Folder}
                                title="Nothing here yet"
                                description="Cases in this state will appear under this tab."
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

