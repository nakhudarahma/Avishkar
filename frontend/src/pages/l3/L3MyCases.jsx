import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/SectionHeader";
import CaseCard from "@/components/CaseCard";
import EmptyState from "@/components/EmptyState";
import { Folder, FileText, Trash2, ArrowRight, Plus } from "lucide-react";
import { L3_CASES } from "@/lib/l3NgoData";
import { OBSERVATIONS } from "@/lib/mockData";
import { getDrafts, deleteDraft } from "@/lib/draftsStore";
import { getAccessToken, listCases } from "@/lib/api";
import { classifyL3Cases } from "@/lib/l3Management";
import { useRealtimeDomain } from "@/lib/realtime";

const draftSummary = (draft) => {
    const obs = (draft.form?.observations || [])
        .map((id) => OBSERVATIONS.find((o) => o.id === id)?.label)
        .filter(Boolean);
    if (obs.length) return obs.slice(0, 2).join(", ");
    return draft.form?.area || draft.form?.location || "Untitled draft";
};

export default function L3MyCases() {
    const navigate = useNavigate();
    const [tab, setTab] = useState("assigned");
    const [drafts, setDrafts] = useState([]);
    const online = Boolean(getAccessToken());
    const [backendCases, setBackendCases] = useState(() => (online ? [] : null));

    const loadCases = useCallback(() => {
        setDrafts(getDrafts());
        if (!online) {
            setBackendCases(null);
            return undefined;
        }
        let active = true;
        listCases()
            .then((rows) => {
                if (active) setBackendCases(rows);
            })
            .catch(() => {
                if (active) setBackendCases([]);
            });
        return () => {
            active = false;
        };
    }, [online]);

    useEffect(() => loadCases(), [loadCases, tab]);

    useRealtimeDomain(["l3_assignments", "cases", "notifications"], loadCases, {
        enabled: online,
    });

    const grouped = online ? classifyL3Cases(backendCases || []) : null;
    const list = online ? (grouped?.[tab] ?? []) : (L3_CASES[tab] ?? []);

    const removeDraft = (id) => {
        deleteDraft(id);
        setDrafts(getDrafts());
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Level 3"
                title="My Cases"
                description="Cases specifically assigned to you by your authorizing Partner NGO, separate from any reports you personally submitted."
            />
            <Tabs value={tab} onValueChange={setTab} className="w-full">
                <TabsList className="bg-card border border-border rounded-xl p-1 h-auto w-full sm:w-auto flex-wrap">
                    <TabsTrigger value="assigned" data-testid="l3-tab-assigned" className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm">
                        Assigned
                    </TabsTrigger>
                    <TabsTrigger value="active" data-testid="l3-tab-active" className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm">
                        Active
                    </TabsTrigger>
                    <TabsTrigger value="reported" data-testid="l3-tab-reported" className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm">
                        Reported
                    </TabsTrigger>
                    <TabsTrigger value="completed" data-testid="l3-tab-completed" className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm">
                        Completed
                    </TabsTrigger>
                    <TabsTrigger value="drafts" data-testid="l3-tab-drafts" className="data-[state=active]:bg-soft-teal data-[state=active]:text-primary rounded-lg px-4 py-2 text-sm">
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
                                            Step {d.step || 1} of 6 · Saved{" "}
                                            {d.updatedAt ? new Date(d.updatedAt).toLocaleString() : "recently"}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 pt-1">
                                    <Link
                                        to={`/report?draft=${d.id}`}
                                        onClick={(e) => e.stopPropagation()}
                                        data-testid={`l3-resume-draft-${d.id}`}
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
                                        data-testid={`l3-delete-draft-${d.id}`}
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
                        list.map((c) => <CaseCard key={c.id} caseItem={c} />)
                    ) : (
                        <div className="md:col-span-2">
                            <EmptyState
                                icon={Folder}
                                title="Nothing here yet"
                                description={
                                    tab === "reported"
                                        ? "Cases you report will appear under this tab."
                                        : "Cases assigned to you in this state will appear here."
                                }
                            />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
