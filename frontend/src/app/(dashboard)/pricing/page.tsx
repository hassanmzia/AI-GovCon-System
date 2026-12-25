"use client";

import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getRateCards,
  getScenarios,
  getLOEEstimates,
  getPricingApprovals,
  getCostModels,
  createScenario,
  submitForApproval,
  decidePricingApproval,
} from "@/services/pricing";
import {
  RateCard,
  PricingScenario,
  LOEEstimate,
  CostModel,
  PricingApproval,
} from "@/types/pricing";
import { fetchAllDeals } from "@/services/analytics";
import { Deal } from "@/types/deal";
import {
  Loader2,
  Plus,
  DollarSign,
  TrendingUp,
  CheckCircle,
  BarChart3,
  X,
  Target,
  Shield,
  AlertTriangle,
  Clock,
  Users,
  FileText,
  Layers,
  Info,
  ChevronDown,
  ChevronUp,
  Award,
} from "lucide-react";

// ── Types ────────────────────────────────────────────────────────────────────

type ActiveTab =
  | "scenarios"
  | "cost-breakdown"
  | "loe-staffing"
  | "rate-cards"
  | "sensitivity"
  | "policies"
  | "approvals";

// ── Constants ────────────────────────────────────────────────────────────────

const STRATEGY_TYPE_LABELS: Record<string, string> = {
  max_profit: "Maximum Profit",
  value_based: "Value-Based",
  competitive: "Competitive",
  aggressive: "Aggressive",
  incumbent_match: "Incumbent Match",
  budget_fit: "Budget Fit",
  floor: "Floor",
};

const STRATEGY_DESCRIPTIONS: Record<string, string> = {
  max_profit:
    "Maximizes profit margin at ~28%. Higher risk of losing on price but maximizes revenue if won. Best for sole-source or low-competition scenarios.",
  value_based:
    "Prices based on perceived value to the customer (~18% margin). Balances profitability with competitiveness for technically complex work.",
  competitive:
    "Market-rate pricing at ~12% margin. The standard approach for competitive bids where technical merit and price are equally weighted.",
  aggressive:
    "Below-market pricing at ~5% margin. Sacrifices short-term profit for strategic wins, market entry, or establishing past performance.",
  incumbent_match:
    "Matches estimated incumbent pricing (~15% margin). Useful when the incumbent advantage is strong and price must be neutralized.",
  budget_fit:
    "Prices just under the government's estimated budget (~10% margin). Uses opportunity estimated value as the ceiling, pricing at 95% of budget.",
  floor:
    "Minimum viable pricing at ~2% margin. Only covers costs with minimal profit. Use for must-win strategic pursuits only.",
};

const STRATEGY_COLORS: Record<string, string> = {
  max_profit: "bg-purple-100 text-purple-700 border-purple-200",
  value_based: "bg-blue-100 text-blue-700 border-blue-200",
  competitive: "bg-green-100 text-green-700 border-green-200",
  aggressive: "bg-orange-100 text-orange-700 border-orange-200",
  incumbent_match: "bg-cyan-100 text-cyan-700 border-cyan-200",
  budget_fit: "bg-yellow-100 text-yellow-800 border-yellow-200",
  floor: "bg-red-100 text-red-700 border-red-200",
};

const POSITION_COLORS: Record<string, string> = {
  "Below market": "text-green-600",
  "At market": "text-blue-600",
  "Above market": "text-red-600",
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function toNum(value: string | number | null | undefined): number {
  if (value == null) return 0;
  const n = typeof value === "string" ? parseFloat(value) : value;
  return isNaN(n) ? 0 : n;
}

function fmt(value: string | number | null | undefined): string {
  if (value == null) return "--";
  const n = toNum(value);
  if (n === 0 && value !== 0 && value !== "0") return "--";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

function fmtExact(value: string | number | null | undefined): string {
  if (value == null) return "--";
  const n = toNum(value);
  if (n === 0 && value !== 0 && value !== "0") return "--";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function fmtPct(value: number | null | undefined, decimals = 1): string {
  if (value == null) return "--";
  return `${(value * 100).toFixed(decimals)}%`;
}

function fmtDate(dateStr: string | null): string {
  if (!dateStr) return "--";
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// ── New Scenario Modal ───────────────────────────────────────────────────────

interface NewScenarioModalProps {
  onClose: () => void;
  onCreated: (scenario: PricingScenario) => void;
  preselectedDealId?: string;
}

function NewScenarioModal({
  onClose,
  onCreated,
  preselectedDealId,
}: NewScenarioModalProps) {
  const [name, setName] = useState("");
  const [strategyType, setStrategyType] = useState("competitive");
  const [dealId, setDealId] = useState(preselectedDealId || "");
  const [deals, setDeals] = useState<Deal[]>([]);
  const [dealsLoading, setDealsLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strategyTypes = Object.entries(STRATEGY_TYPE_LABELS).map(
    ([value, label]) => ({ value, label })
  );

  useEffect(() => {
    fetchAllDeals()
      .then((d) => setDeals(d))
      .catch(() => {})
      .finally(() => setDealsLoading(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !dealId) {
      setError("Name and deal are required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const scenario = await createScenario({
        name: name.trim(),
        strategy_type: strategyType as PricingScenario["strategy_type"],
        deal: dealId,
      });
      onCreated(scenario);
    } catch {
      setError("Failed to create scenario. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-lg border bg-background shadow-lg">
        <div className="flex items-center justify-between border-b px-6 py-4">
          <h2 className="text-lg font-semibold">New Pricing Scenario</h2>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-muted text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">
              Scenario Name <span className="text-red-500">*</span>
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Base Scenario - FFP"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Strategy Type</label>
            <select
              value={strategyType}
              onChange={(e) => setStrategyType(e.target.value)}
              className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {strategyTypes.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground mt-1">
              {STRATEGY_DESCRIPTIONS[strategyType]?.split(".")[0]}.
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">
              Deal <span className="text-red-500">*</span>
            </label>
            {dealsLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading deals...
              </div>
            ) : (
              <select
                value={dealId}
                onChange={(e) => setDealId(e.target.value)}
                className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">Select a deal...</option>
                {deals.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || dealsLoading}>
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Creating...
                </>
              ) : (
                "Create Scenario"
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Collapsible Section ──────────────────────────────────────────────────────

function Collapsible({
  title,
  defaultOpen = false,
  badge,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border rounded-lg">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center justify-between w-full px-4 py-3 text-sm font-medium hover:bg-muted/50 transition-colors"
      >
        <span className="flex items-center gap-2">
          {title}
          {badge}
        </span>
        {open ? (
          <ChevronUp className="h-4 w-4 text-muted-foreground" />
        ) : (
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        )}
      </button>
      {open && <div className="px-4 pb-4 border-t">{children}</div>}
    </div>
  );
}

// ── Stat Card ────────────────────────────────────────────────────────────────

function StatCard({
  label,
  value,
  sub,
  icon: Icon,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ElementType;
}) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="text-2xl font-bold">{value}</p>
            {sub && (
              <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
            )}
          </div>
          <Icon className="h-8 w-8 text-muted-foreground" />
        </div>
      </CardContent>
    </Card>
  );
}

// ── Approvals Tab ─────────────────────────────────────────────────────────────

function ApprovalsTab({
  scenarios,
  approvals,
  dealFilter,
  onRefresh,
}: {
  scenarios: PricingScenario[];
  approvals: PricingApproval[];
  dealFilter: string;
  onRefresh: () => void;
}) {
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [rejectNotes, setRejectNotes] = useState("");
  const [showRejectModal, setShowRejectModal] = useState<string | null>(null);

  const approvedScenarioIds = new Set(approvals.map((a) => a.scenario));

  const handleSubmit = async (scenarioId: string) => {
    if (!dealFilter) return;
    setSubmitting(scenarioId);
    try {
      await submitForApproval(scenarioId, dealFilter);
      onRefresh();
    } catch (err) {
      console.error("Failed to submit for approval:", err);
    }
    setSubmitting(null);
  };

  const handleDecide = async (approvalId: string, decision: "approved" | "rejected", notes?: string) => {
    setDeciding(approvalId);
    try {
      await decidePricingApproval(approvalId, decision, notes);
      onRefresh();
    } catch (err) {
      console.error("Failed to decide approval:", err);
    }
    setDeciding(null);
    setShowRejectModal(null);
    setRejectNotes("");
  };

  return (
    <div className="space-y-4">
      {/* Submit Scenarios for Approval */}
      {dealFilter && scenarios.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Submit Scenario for Approval</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {scenarios.map((s) => {
                const alreadySubmitted = approvedScenarioIds.has(s.id);
                return (
                  <div
                    key={s.id}
                    className="flex items-center justify-between p-3 border rounded-lg"
                  >
                    <div>
                      <span className="font-medium text-sm">{s.name}</span>
                      <span className="text-muted-foreground text-xs ml-2">
                        {fmt(s.total_price)} &middot; {fmtPct(toNum(s.margin_pct))} margin
                        {s.is_recommended && (
                          <span className="ml-1.5 text-green-600 font-medium">(Recommended)</span>
                        )}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant={alreadySubmitted ? "ghost" : "default"}
                      disabled={alreadySubmitted || submitting === s.id}
                      onClick={() => handleSubmit(s.id)}
                      className="text-xs h-7"
                    >
                      {submitting === s.id
                        ? "Submitting..."
                        : alreadySubmitted
                          ? "Already Submitted"
                          : "Submit for Approval"}
                    </Button>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Approval Records */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            Pricing Approvals (HITL Gates)
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              ({approvals.length} records)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {approvals.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12">
              <CheckCircle className="h-10 w-10 text-muted-foreground mb-3" />
              <p className="text-muted-foreground">
                No approval requests found. Submit a scenario above to start the
                approval process.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {approvals.map((a) => {
                const scenario = scenarios.find((s) => s.id === a.scenario);
                return (
                  <div
                    key={a.id}
                    className="border rounded-lg p-4"
                  >
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="font-medium text-sm">
                          {scenario?.name || "Unknown Scenario"}
                          {scenario && (
                            <span className="ml-2 text-muted-foreground font-normal">
                              {fmt(scenario.total_price)} &middot; {fmtPct(toNum(scenario.margin_pct))} margin
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground mt-1">
                          Submitted {fmtDate(a.created_at)}
                          {a.decided_at && <> &middot; Decided {fmtDate(a.decided_at)}</>}
                        </div>
                        {a.notes && (
                          <div className="text-xs mt-2 p-2 bg-muted/50 rounded">
                            {a.notes}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            a.status === "approved"
                              ? "bg-green-100 text-green-700"
                              : a.status === "rejected"
                                ? "bg-red-100 text-red-700"
                                : "bg-yellow-100 text-yellow-700"
                          }`}
                        >
                          {a.status.charAt(0).toUpperCase() + a.status.slice(1)}
                        </span>
                        {a.status === "pending" && (
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              variant="default"
                              className="text-xs h-7 bg-green-600 hover:bg-green-700"
                              disabled={deciding === a.id}
                              onClick={() => handleDecide(a.id, "approved")}
                            >
                              {deciding === a.id ? "..." : "Approve"}
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              className="text-xs h-7"
                              disabled={deciding === a.id}
                              onClick={() => setShowRejectModal(a.id)}
                            >
                              Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Reject modal inline */}
                    {showRejectModal === a.id && (
                      <div className="mt-3 p-3 border rounded bg-muted/30 space-y-2">
                        <p className="text-sm font-medium">Rejection reason:</p>
                        <Input
                          value={rejectNotes}
                          onChange={(e) => setRejectNotes(e.target.value)}
                          placeholder="Enter reason for rejection..."
                          className="text-sm"
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="destructive"
                            className="text-xs"
                            onClick={() => handleDecide(a.id, "rejected", rejectNotes)}
                          >
                            Confirm Reject
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-xs"
                            onClick={() => { setShowRejectModal(null); setRejectNotes(""); }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="rounded-lg border p-4">
        <h4 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
          <Info className="h-4 w-4" /> Approval Workflow
        </h4>
        <div className="text-sm text-muted-foreground space-y-1">
          <p>
            1. <strong>Submit</strong> &mdash; Select a pricing scenario above and
            submit it for review.
          </p>
          <p>
            2. <strong>Review</strong> &mdash; Pricing lead reviews cost build-up,
            margins, and competitive positioning.
          </p>
          <p>
            3. <strong>Approve / Reject</strong> &mdash; Click the action buttons
            to approve or reject with notes. Approved scenarios can be used in
            proposal pricing volumes.
          </p>
        </div>
      </div>
    </div>
  );
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function PricingPage() {
  const searchParams = useSearchParams();
  const dealFilter = searchParams.get("deal") || "";

  const [activeTab, setActiveTab] = useState<ActiveTab>("scenarios");
  const [showNewModal, setShowNewModal] = useState(false);

  const [scenarios, setScenarios] = useState<PricingScenario[]>([]);
  const [costModels, setCostModels] = useState<CostModel[]>([]);
  const [rateCards, setRateCards] = useState<RateCard[]>([]);
  const [loeEstimates, setLoeEstimates] = useState<LOEEstimate[]>([]);
  const [approvals, setApprovals] = useState<PricingApproval[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedScenario, setSelectedScenario] =
    useState<PricingScenario | null>(null);

  const dealParams: Record<string, string> = dealFilter
    ? { deal: dealFilter }
    : {};

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [scenariosData, costData, rateData, loeData, approvalData] =
        await Promise.all([
          getScenarios(dealParams),
          getCostModels(dealParams),
          getRateCards(),
          getLOEEstimates(dealParams),
          getPricingApprovals(dealParams),
        ]);
      setScenarios(scenariosData.results || []);
      setCostModels(costData.results || []);
      setRateCards(rateData.results || []);
      setLoeEstimates(loeData.results || []);
      setApprovals(approvalData.results || []);
    } catch (err) {
      setError("Failed to load pricing data. Please try again.");
      console.error("Error fetching pricing data:", err);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // ── Computed stats ─────────────────────────────────────────────────────────

  const recommended = scenarios.find((s) => s.is_recommended);
  const totalPipelineValue = scenarios.reduce(
    (sum, s) => sum + toNum(s.total_price),
    0
  );
  const avgMargin =
    scenarios.length > 0
      ? scenarios.reduce((sum, s) => sum + toNum(s.margin_pct), 0) /
        scenarios.length
      : 0;
  const bestEV = scenarios.length
    ? Math.max(...scenarios.map((s) => toNum(s.expected_value)))
    : 0;
  const totalLOEHours = loeEstimates.reduce(
    (sum, l) => sum + (l.total_hours || 0),
    0
  );
  const latestCostModel = costModels.length ? costModels[0] : null;

  const getApprovalForScenario = (scenarioId: string) =>
    approvals.find((a) => a.scenario === scenarioId);

  // ── Tab config ─────────────────────────────────────────────────────────────

  const tabs: { key: ActiveTab; label: string; icon: React.ElementType }[] = [
    { key: "scenarios", label: "Scenario Comparison", icon: BarChart3 },
    { key: "cost-breakdown", label: "Cost Breakdown", icon: Layers },
    { key: "loe-staffing", label: "LOE & Staffing", icon: Users },
    { key: "rate-cards", label: "Rate Cards", icon: DollarSign },
    { key: "sensitivity", label: "Risk Analysis", icon: AlertTriangle },
    { key: "policies", label: "Pricing Policies", icon: Shield },
    { key: "approvals", label: "Approvals", icon: CheckCircle },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
            Pricing & Cost Analysis
          </h1>
          <p className="text-muted-foreground">
            {dealFilter
              ? "Comprehensive pricing analysis for the selected deal"
              : "Full cost breakdown, scenario analysis, and pricing policy management"}
          </p>
          {dealFilter && (
            <a
              href="/pricing"
              className="text-xs text-primary hover:underline mt-1 inline-block"
            >
              Clear deal filter &mdash; show all pricing data
            </a>
          )}
        </div>
        <Button onClick={() => setShowNewModal(true)}>
          <Plus className="mr-2 h-4 w-4" />
          New Scenario
        </Button>
      </div>

      {showNewModal && (
        <NewScenarioModal
          onClose={() => setShowNewModal(false)}
          preselectedDealId={dealFilter}
          onCreated={(scenario) => {
            setScenarios((prev) => [scenario, ...prev]);
            setShowNewModal(false);
          }}
        />
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Total Cost"
          value={fmt(latestCostModel?.total_cost)}
          sub={
            latestCostModel
              ? `v${latestCostModel.version} cost model`
              : "No cost model"
          }
          icon={Layers}
        />
        <StatCard
          label="Recommended Price"
          value={recommended ? fmt(recommended.total_price) : "--"}
          sub={
            recommended
              ? `${STRATEGY_TYPE_LABELS[recommended.strategy_type]} strategy`
              : "No recommendation"
          }
          icon={Target}
        />
        <StatCard
          label="Best Expected Value"
          value={fmt(bestEV)}
          sub={`Across ${scenarios.length} scenarios`}
          icon={TrendingUp}
        />
        <StatCard
          label="Total LOE"
          value={totalLOEHours.toLocaleString() + " hrs"}
          sub={`${loeEstimates.reduce((s, l) => s + (l.total_ftes || 0), 0).toFixed(1)} FTEs`}
          icon={Clock}
        />
        <StatCard
          label="Avg Margin"
          value={`${(avgMargin * 100).toFixed(1)}%`}
          sub={`Pipeline: ${fmt(totalPipelineValue)}`}
          icon={DollarSign}
        />
      </div>

      {/* Tabs */}
      <div className="border-b overflow-x-auto">
        <nav className="-mb-px flex space-x-6">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`whitespace-nowrap border-b-2 py-3 px-1 text-sm font-medium transition-colors flex items-center gap-1.5 ${
                  activeTab === tab.key
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:border-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          <span className="ml-3 text-muted-foreground">
            Loading pricing data...
          </span>
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-12">
          <p className="text-red-600 mb-4">{error}</p>
          <Button variant="outline" onClick={fetchData}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          {/* ════════════════════════════════════════════════════════════════
               TAB 1: SCENARIO COMPARISON
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "scenarios" && (
            <div className="space-y-6">
              {scenarios.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <BarChart3 className="h-10 w-10 text-muted-foreground mb-3" />
                    <p className="text-muted-foreground">
                      No pricing scenarios found. Run the Pricing Agent from a
                      deal to generate scenarios.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <>
                  {/* Comparison grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {scenarios.map((s) => {
                      const approval = getApprovalForScenario(s.id);
                      const isSelected = selectedScenario?.id === s.id;
                      return (
                        <Card
                          key={s.id}
                          className={`cursor-pointer transition-all hover:shadow-md ${isSelected ? "ring-2 ring-primary" : ""} ${s.is_recommended ? "border-green-300" : ""}`}
                          onClick={() => setSelectedScenario(isSelected ? null : s)}
                        >
                          <CardContent className="pt-5 pb-4 space-y-3">
                            <div className="flex items-start justify-between">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-sm">
                                    {s.name}
                                  </span>
                                  {s.is_recommended && (
                                    <Award className="h-4 w-4 text-green-600" />
                                  )}
                                </div>
                                <span
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium mt-1 border ${STRATEGY_COLORS[s.strategy_type] || "bg-gray-100 text-gray-700"}`}
                                >
                                  {STRATEGY_TYPE_LABELS[s.strategy_type]}
                                </span>
                              </div>
                              {approval && (
                                <span
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                    approval.status === "approved"
                                      ? "bg-green-100 text-green-700"
                                      : approval.status === "rejected"
                                        ? "bg-red-100 text-red-700"
                                        : "bg-yellow-100 text-yellow-700"
                                  }`}
                                >
                                  {approval.status.charAt(0).toUpperCase() +
                                    approval.status.slice(1)}
                                </span>
                              )}
                            </div>

                            <div className="text-2xl font-bold">
                              {fmt(s.total_price)}
                            </div>

                            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">
                                  Profit
                                </span>
                                <span className="font-medium">
                                  {fmt(s.profit)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">
                                  Margin
                                </span>
                                <span className="font-medium">
                                  {fmtPct(toNum(s.margin_pct))}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">
                                  P(Win)
                                </span>
                                <span className="font-medium">
                                  {fmtPct(s.probability_of_win)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">
                                  Exp. Value
                                </span>
                                <span className="font-medium">
                                  {fmt(s.expected_value)}
                                </span>
                              </div>
                            </div>

                            {s.competitive_position && (
                              <div className="flex items-center gap-1 text-xs">
                                <Target className="h-3 w-3" />
                                <span
                                  className={`font-medium ${POSITION_COLORS[s.competitive_position] || ""}`}
                                >
                                  {s.competitive_position}
                                </span>
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>

                  {/* Selected scenario detail */}
                  {selectedScenario && (
                    <Card>
                      <CardHeader>
                        <CardTitle className="text-lg flex items-center gap-2">
                          <FileText className="h-5 w-5" />
                          {selectedScenario.name} &mdash; Detailed Analysis
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <div className="rounded-lg bg-muted/50 p-4">
                          <h4 className="text-sm font-semibold mb-2">
                            Strategy Rationale
                          </h4>
                          <p className="text-sm text-muted-foreground">
                            {selectedScenario.rationale ||
                              STRATEGY_DESCRIPTIONS[
                                selectedScenario.strategy_type
                              ] ||
                              "No rationale provided."}
                          </p>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                          <div className="rounded-lg border p-3">
                            <p className="text-xs text-muted-foreground">
                              Total Price
                            </p>
                            <p className="text-lg font-bold">
                              {fmt(selectedScenario.total_price)}
                            </p>
                          </div>
                          <div className="rounded-lg border p-3">
                            <p className="text-xs text-muted-foreground">
                              Profit
                            </p>
                            <p className="text-lg font-bold text-green-600">
                              {fmt(selectedScenario.profit)}
                            </p>
                          </div>
                          <div className="rounded-lg border p-3">
                            <p className="text-xs text-muted-foreground">
                              Win Probability
                            </p>
                            <p className="text-lg font-bold">
                              {fmtPct(selectedScenario.probability_of_win)}
                            </p>
                          </div>
                          <div className="rounded-lg border p-3">
                            <p className="text-xs text-muted-foreground">
                              Expected Value
                            </p>
                            <p className="text-lg font-bold text-primary">
                              {fmt(selectedScenario.expected_value)}
                            </p>
                          </div>
                        </div>

                        {/* Sensitivity data if available */}
                        {selectedScenario.sensitivity_data &&
                          Object.keys(selectedScenario.sensitivity_data)
                            .length > 0 && (
                            <div>
                              <h4 className="text-sm font-semibold mb-2">
                                Monte Carlo Price Distribution
                              </h4>
                              <div className="grid grid-cols-4 md:grid-cols-7 gap-2 text-center">
                                {[
                                  "min",
                                  "p10",
                                  "p25",
                                  "p50",
                                  "p75",
                                  "p90",
                                  "max",
                                ].map((key) => {
                                  const val = (
                                    selectedScenario.sensitivity_data as Record<
                                      string,
                                      number
                                    >
                                  )[key];
                                  return (
                                    <div
                                      key={key}
                                      className="rounded border p-2"
                                    >
                                      <p className="text-[10px] text-muted-foreground uppercase">
                                        {key}
                                      </p>
                                      <p className="text-xs font-semibold">
                                        {val ? fmt(val) : "--"}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                      </CardContent>
                    </Card>
                  )}

                  {/* Side-by-side comparison table */}
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-lg">
                        Side-by-Side Comparison
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b text-left">
                              <th className="pb-3 pr-4 font-medium text-muted-foreground">
                                Metric
                              </th>
                              {scenarios.map((s) => (
                                <th
                                  key={s.id}
                                  className={`pb-3 pr-4 font-medium text-center ${s.is_recommended ? "text-green-700" : "text-muted-foreground"}`}
                                >
                                  {s.name}
                                  {s.is_recommended && " *"}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {[
                              {
                                label: "Total Price",
                                fn: (s: PricingScenario) =>
                                  fmt(s.total_price),
                              },
                              {
                                label: "Profit",
                                fn: (s: PricingScenario) => fmt(s.profit),
                              },
                              {
                                label: "Margin %",
                                fn: (s: PricingScenario) =>
                                  fmtPct(toNum(s.margin_pct)),
                              },
                              {
                                label: "P(Win)",
                                fn: (s: PricingScenario) =>
                                  fmtPct(s.probability_of_win),
                              },
                              {
                                label: "Expected Value",
                                fn: (s: PricingScenario) =>
                                  fmt(s.expected_value),
                              },
                              {
                                label: "Market Position",
                                fn: (s: PricingScenario) =>
                                  s.competitive_position || "--",
                              },
                            ].map((row) => (
                              <tr key={row.label} className="border-b">
                                <td className="py-2.5 pr-4 font-medium text-muted-foreground">
                                  {row.label}
                                </td>
                                {scenarios.map((s) => (
                                  <td
                                    key={s.id}
                                    className={`py-2.5 pr-4 text-center font-medium ${s.is_recommended ? "text-green-700" : ""}`}
                                  >
                                    {row.fn(s)}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  </Card>
                </>
              )}
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 2: COST BREAKDOWN
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "cost-breakdown" && (
            <div className="space-y-6">
              {costModels.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <Layers className="h-10 w-10 text-muted-foreground mb-3" />
                    <p className="text-muted-foreground">
                      No cost models found. Run the Pricing Agent to generate a
                      cost build-up.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                costModels.map((cm) => {
                  const total = toNum(cm.total_cost);
                  const components = [
                    {
                      label: "Direct Labor",
                      value: cm.direct_labor,
                      pct: total ? (toNum(cm.direct_labor) / total) * 100 : 0,
                      color: "bg-blue-500",
                    },
                    {
                      label: "Fringe Benefits",
                      value: cm.fringe_benefits,
                      pct: total
                        ? (toNum(cm.fringe_benefits) / total) * 100
                        : 0,
                      color: "bg-cyan-500",
                      rate: toNum(cm.fringe_rate),
                    },
                    {
                      label: "Overhead",
                      value: cm.overhead,
                      pct: total ? (toNum(cm.overhead) / total) * 100 : 0,
                      color: "bg-indigo-500",
                      rate: toNum(cm.overhead_rate),
                    },
                    {
                      label: "G&A Expense",
                      value: cm.ga_expense,
                      pct: total ? (toNum(cm.ga_expense) / total) * 100 : 0,
                      color: "bg-purple-500",
                      rate: toNum(cm.ga_rate),
                    },
                    {
                      label: "ODCs",
                      value: cm.odcs,
                      pct: total ? (toNum(cm.odcs) / total) * 100 : 0,
                      color: "bg-orange-500",
                    },
                    {
                      label: "Subcontractors",
                      value: cm.subcontractor_costs,
                      pct: total
                        ? (toNum(cm.subcontractor_costs) / total) * 100
                        : 0,
                      color: "bg-amber-500",
                    },
                    {
                      label: "Travel",
                      value: cm.travel,
                      pct: total ? (toNum(cm.travel) / total) * 100 : 0,
                      color: "bg-teal-500",
                    },
                    {
                      label: "Materials",
                      value: cm.materials,
                      pct: total ? (toNum(cm.materials) / total) * 100 : 0,
                      color: "bg-green-500",
                    },
                  ];

                  return (
                    <div key={cm.id} className="space-y-4">
                      <Card>
                        <CardHeader>
                          <CardTitle className="text-lg flex items-center justify-between">
                            <span>
                              Cost Model v{cm.version}
                            </span>
                            <span className="text-2xl font-bold">
                              {fmt(cm.total_cost)}
                            </span>
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-6">
                          {/* Cost bar */}
                          <div>
                            <div className="flex h-6 rounded-full overflow-hidden">
                              {components
                                .filter((c) => toNum(c.value) > 0)
                                .map((c) => (
                                  <div
                                    key={c.label}
                                    className={`${c.color} transition-all`}
                                    style={{ width: `${c.pct}%` }}
                                    title={`${c.label}: ${fmt(c.value)} (${c.pct.toFixed(1)}%)`}
                                  />
                                ))}
                            </div>
                            <div className="flex flex-wrap gap-3 mt-3">
                              {components
                                .filter((c) => toNum(c.value) > 0)
                                .map((c) => (
                                  <div
                                    key={c.label}
                                    className="flex items-center gap-1.5 text-xs"
                                  >
                                    <div
                                      className={`w-2.5 h-2.5 rounded-full ${c.color}`}
                                    />
                                    <span className="text-muted-foreground">
                                      {c.label}
                                    </span>
                                  </div>
                                ))}
                            </div>
                          </div>

                          {/* Detail table */}
                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="border-b text-left">
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground">
                                    Cost Element
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                                    Amount
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                                    % of Total
                                  </th>
                                  <th className="pb-3 font-medium text-muted-foreground text-right">
                                    Applied Rate
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {components
                                  .filter((c) => toNum(c.value) > 0)
                                  .map((c) => (
                                    <tr
                                      key={c.label}
                                      className="border-b hover:bg-muted/50"
                                    >
                                      <td className="py-2.5 pr-4 font-medium flex items-center gap-2">
                                        <div
                                          className={`w-2 h-2 rounded-full ${c.color}`}
                                        />
                                        {c.label}
                                      </td>
                                      <td className="py-2.5 pr-4 text-right font-mono">
                                        {fmtExact(c.value)}
                                      </td>
                                      <td className="py-2.5 pr-4 text-right text-muted-foreground">
                                        {c.pct.toFixed(1)}%
                                      </td>
                                      <td className="py-2.5 text-right text-muted-foreground">
                                        {"rate" in c && c.rate != null
                                          ? `${(toNum(c.rate) * 100).toFixed(0)}%`
                                          : "--"}
                                      </td>
                                    </tr>
                                  ))}
                                <tr className="font-bold">
                                  <td className="py-3 pr-4">Total Cost</td>
                                  <td className="py-3 pr-4 text-right font-mono">
                                    {fmtExact(cm.total_cost)}
                                  </td>
                                  <td className="py-3 pr-4 text-right">
                                    100.0%
                                  </td>
                                  <td className="py-3"></td>
                                </tr>
                              </tbody>
                            </table>
                          </div>

                          {/* Indirect rates explanation */}
                          <div className="rounded-lg bg-muted/50 p-4">
                            <h4 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                              <Info className="h-4 w-4" /> Indirect Rate
                              Structure
                            </h4>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                              <div>
                                <p className="text-muted-foreground">
                                  Fringe Benefits Rate
                                </p>
                                <p className="font-semibold">
                                  {(toNum(cm.fringe_rate) * 100).toFixed(0)}%
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Applied to direct labor. Covers FICA, health
                                  insurance, PTO, 401k, workers comp.
                                </p>
                              </div>
                              <div>
                                <p className="text-muted-foreground">
                                  Overhead Rate
                                </p>
                                <p className="font-semibold">
                                  {(toNum(cm.overhead_rate) * 100).toFixed(0)}%
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Applied to direct labor. Covers facilities,
                                  IT, management, training, B&P costs.
                                </p>
                              </div>
                              <div>
                                <p className="text-muted-foreground">
                                  G&A Rate
                                </p>
                                <p className="font-semibold">
                                  {(toNum(cm.ga_rate) * 100).toFixed(0)}%
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Applied to total cost base. Covers executive
                                  staff, legal, finance, HR, corporate ops.
                                </p>
                              </div>
                            </div>
                          </div>
                        </CardContent>
                      </Card>

                      {/* Labor detail breakdown */}
                      {cm.labor_detail && cm.labor_detail.length > 0 && (
                        <Collapsible
                          title="Labor Category Breakdown"
                          defaultOpen
                          badge={
                            <span className="text-xs text-muted-foreground font-normal">
                              ({cm.labor_detail.length} categories)
                            </span>
                          }
                        >
                          <table className="w-full text-sm mt-3">
                            <thead>
                              <tr className="border-b text-left">
                                <th className="pb-2 pr-4 font-medium text-muted-foreground">
                                  Labor Category
                                </th>
                                <th className="pb-2 pr-4 font-medium text-muted-foreground text-right">
                                  Hours
                                </th>
                                <th className="pb-2 pr-4 font-medium text-muted-foreground text-right">
                                  Rate ($/hr)
                                </th>
                                <th className="pb-2 font-medium text-muted-foreground text-right">
                                  Total
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {cm.labor_detail.map((ld, i) => (
                                <tr key={i} className="border-b">
                                  <td className="py-2 pr-4">{ld.category}</td>
                                  <td className="py-2 pr-4 text-right font-mono">
                                    {toNum(ld.hours).toLocaleString()}
                                  </td>
                                  <td className="py-2 pr-4 text-right font-mono">
                                    ${toNum(ld.rate).toFixed(2)}
                                  </td>
                                  <td className="py-2 text-right font-mono font-medium">
                                    {fmtExact(ld.total)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </Collapsible>
                      )}

                      {/* Sub detail */}
                      {cm.sub_detail && cm.sub_detail.length > 0 && (
                        <Collapsible
                          title="Subcontractor Details"
                          badge={
                            <span className="text-xs text-muted-foreground font-normal">
                              ({cm.sub_detail.length} items)
                            </span>
                          }
                        >
                          <div className="mt-3 space-y-2">
                            {cm.sub_detail.map((sub, i) => (
                              <div
                                key={i}
                                className="flex justify-between text-sm border-b pb-2"
                              >
                                <span>
                                  {(sub as Record<string, string>).name ||
                                    (sub as Record<string, string>)
                                      .description ||
                                    `Sub ${i + 1}`}
                                </span>
                                <span className="font-mono">
                                  {fmtExact(
                                    (sub as Record<string, number>).amount ||
                                      (sub as Record<string, number>).total
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                        </Collapsible>
                      )}

                      {/* ODC and travel details */}
                      {cm.odc_detail && cm.odc_detail.length > 0 && (
                        <Collapsible
                          title="Other Direct Costs (ODCs)"
                          badge={
                            <span className="text-xs text-muted-foreground font-normal">
                              ({cm.odc_detail.length} items)
                            </span>
                          }
                        >
                          <div className="mt-3 space-y-2">
                            {cm.odc_detail.map((odc, i) => (
                              <div
                                key={i}
                                className="flex justify-between text-sm border-b pb-2"
                              >
                                <span>
                                  {(odc as Record<string, string>).name ||
                                    (odc as Record<string, string>)
                                      .description ||
                                    `ODC ${i + 1}`}
                                </span>
                                <span className="font-mono">
                                  {fmtExact(
                                    (odc as Record<string, number>).amount ||
                                      (odc as Record<string, number>).total
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                        </Collapsible>
                      )}

                      {cm.travel_detail && cm.travel_detail.length > 0 && (
                        <Collapsible
                          title="Travel Detail"
                          badge={
                            <span className="text-xs text-muted-foreground font-normal">
                              ({cm.travel_detail.length} items)
                            </span>
                          }
                        >
                          <div className="mt-3 space-y-2">
                            {cm.travel_detail.map((t, i) => (
                              <div
                                key={i}
                                className="flex justify-between text-sm border-b pb-2"
                              >
                                <span>
                                  {(t as Record<string, string>).description ||
                                    (t as Record<string, string>).name ||
                                    `Trip ${i + 1}`}
                                </span>
                                <span className="font-mono">
                                  {fmtExact(
                                    (t as Record<string, number>).amount ||
                                      (t as Record<string, number>).total
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                        </Collapsible>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 3: LOE & STAFFING
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "loe-staffing" && (
            <div className="space-y-6">
              {loeEstimates.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <Users className="h-10 w-10 text-muted-foreground mb-3" />
                    <p className="text-muted-foreground">
                      No LOE estimates found.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                loeEstimates.map((loe) => (
                  <div key={loe.id} className="space-y-4">
                    {/* LOE header */}
                    <Card>
                      <CardHeader>
                        <CardTitle className="text-lg flex items-center justify-between flex-wrap gap-2">
                          <span>
                            LOE Estimate v{loe.version}
                            <span className="ml-2 text-sm font-normal text-muted-foreground">
                              {loe.estimation_method_display ||
                                loe.estimation_method}
                            </span>
                          </span>
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              loe.confidence_level >= 0.7
                                ? "bg-green-100 text-green-700"
                                : loe.confidence_level >= 0.5
                                  ? "bg-amber-100 text-amber-700"
                                  : "bg-red-100 text-red-700"
                            }`}
                          >
                            {(loe.confidence_level * 100).toFixed(0)}%
                            confidence
                          </span>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                          <div className="rounded-lg border p-3 text-center">
                            <p className="text-xs text-muted-foreground">
                              Total Hours
                            </p>
                            <p className="text-xl font-bold">
                              {loe.total_hours?.toLocaleString()}
                            </p>
                          </div>
                          <div className="rounded-lg border p-3 text-center">
                            <p className="text-xs text-muted-foreground">
                              FTEs Required
                            </p>
                            <p className="text-xl font-bold">
                              {loe.total_ftes?.toFixed(1)}
                            </p>
                          </div>
                          <div className="rounded-lg border p-3 text-center">
                            <p className="text-xs text-muted-foreground">
                              Duration
                            </p>
                            <p className="text-xl font-bold">
                              {loe.duration_months} months
                            </p>
                          </div>
                          <div className="rounded-lg border p-3 text-center">
                            <p className="text-xs text-muted-foreground">
                              Avg Hours/Month
                            </p>
                            <p className="text-xl font-bold">
                              {loe.duration_months
                                ? Math.round(
                                    loe.total_hours / loe.duration_months
                                  ).toLocaleString()
                                : "--"}
                            </p>
                          </div>
                        </div>

                        {/* WBS table */}
                        {loe.wbs_elements && loe.wbs_elements.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="border-b text-left">
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground">
                                    WBS
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground">
                                    Task
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground">
                                    Labor Category
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                                    Optimistic
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                                    Likely
                                  </th>
                                  <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                                    Pessimistic
                                  </th>
                                  <th className="pb-3 font-medium text-muted-foreground text-right">
                                    Estimated
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {loe.wbs_elements.map((wbs, idx) => (
                                  <tr
                                    key={idx}
                                    className="border-b hover:bg-muted/50"
                                  >
                                    <td className="py-2.5 pr-4 font-mono text-xs">
                                      {wbs.wbs_id}
                                    </td>
                                    <td className="py-2.5 pr-4 font-medium">
                                      {wbs.name}
                                    </td>
                                    <td className="py-2.5 pr-4 text-muted-foreground">
                                      {wbs.labor_category}
                                    </td>
                                    <td className="py-2.5 pr-4 text-right text-muted-foreground">
                                      {wbs.hours_optimistic?.toLocaleString() ||
                                        "--"}
                                    </td>
                                    <td className="py-2.5 pr-4 text-right text-muted-foreground">
                                      {wbs.hours_likely?.toLocaleString() ||
                                        "--"}
                                    </td>
                                    <td className="py-2.5 pr-4 text-right text-muted-foreground">
                                      {wbs.hours_pessimistic?.toLocaleString() ||
                                        "--"}
                                    </td>
                                    <td className="py-2.5 text-right font-medium">
                                      {wbs.hours_estimated?.toLocaleString() ||
                                        "--"}
                                    </td>
                                  </tr>
                                ))}
                                <tr className="font-bold">
                                  <td className="py-3 pr-4" colSpan={3}>
                                    Total
                                  </td>
                                  <td
                                    className="py-3 pr-4 text-right"
                                    colSpan={3}
                                  ></td>
                                  <td className="py-3 text-right">
                                    {loe.total_hours?.toLocaleString()}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    {/* Key Personnel */}
                    {loe.key_personnel && loe.key_personnel.length > 0 && (
                      <Collapsible
                        title="Key Personnel"
                        defaultOpen
                        badge={
                          <span className="text-xs text-muted-foreground font-normal">
                            ({loe.key_personnel.length} people)
                          </span>
                        }
                      >
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                          {loe.key_personnel.map((kp, i) => (
                            <div key={i} className="rounded-lg border p-3">
                              <p className="font-medium text-sm">
                                {(kp as Record<string, string>).name ||
                                  `Person ${i + 1}`}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {(kp as Record<string, string>).role ||
                                  (kp as Record<string, string>)
                                    .labor_category ||
                                  ""}
                              </p>
                            </div>
                          ))}
                        </div>
                      </Collapsible>
                    )}

                    {/* Assumptions */}
                    {loe.assumptions && loe.assumptions.length > 0 && (
                      <Collapsible
                        title="Assumptions"
                        badge={
                          <span className="text-xs text-muted-foreground font-normal">
                            ({loe.assumptions.length})
                          </span>
                        }
                      >
                        <ul className="mt-3 space-y-1.5">
                          {loe.assumptions.map((a, i) => (
                            <li
                              key={i}
                              className="text-sm text-muted-foreground flex gap-2"
                            >
                              <span className="text-primary font-mono text-xs mt-0.5">
                                {i + 1}.
                              </span>
                              {a}
                            </li>
                          ))}
                        </ul>
                      </Collapsible>
                    )}

                    {/* Risks */}
                    {loe.risks && loe.risks.length > 0 && (
                      <Collapsible
                        title="Risks"
                        badge={
                          <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-red-100 text-red-700">
                            {loe.risks.length}
                          </span>
                        }
                      >
                        <ul className="mt-3 space-y-1.5">
                          {loe.risks.map((r, i) => (
                            <li
                              key={i}
                              className="text-sm text-muted-foreground flex gap-2"
                            >
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 mt-0.5 shrink-0" />
                              {r}
                            </li>
                          ))}
                        </ul>
                      </Collapsible>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 4: RATE CARDS
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "rate-cards" && (
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center justify-between">
                    <span>
                      Labor Category Rate Cards
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        ({rateCards.length} categories)
                      </span>
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {rateCards.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12">
                      <p className="text-muted-foreground">
                        No rate cards found.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-left">
                            <th className="pb-3 pr-4 font-medium text-muted-foreground">
                              Labor Category
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground">
                              GSA SIN / Equiv.
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              Internal
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              GSA Rate
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              Proposed
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              Market Low
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              Market Med
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-right">
                              Market High
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground text-center">
                              Exp. (yrs)
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground">
                              Education
                            </th>
                            <th className="pb-3 pr-4 font-medium text-muted-foreground">
                              Clearance
                            </th>
                            <th className="pb-3 font-medium text-muted-foreground">
                              Status
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {rateCards.map((card) => {
                            const proposed = toNum(card.proposed_rate);
                            const low = toNum(card.market_low);
                            const high = toNum(card.market_high);
                            let positionClass = "";
                            if (proposed && low && high) {
                              if (proposed < low) positionClass = "text-green-600";
                              else if (proposed > high) positionClass = "text-red-600";
                              else positionClass = "text-blue-600";
                            }
                            return (
                              <tr
                                key={card.id}
                                className="border-b hover:bg-muted/50"
                              >
                                <td className="py-2.5 pr-4 font-medium">
                                  {card.labor_category}
                                </td>
                                <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                                  {card.gsa_sin && (
                                    <span className="font-mono">
                                      {card.gsa_sin}
                                    </span>
                                  )}
                                  {card.gsa_sin && card.gsa_equivalent && " / "}
                                  {card.gsa_equivalent || (!card.gsa_sin && "--")}
                                </td>
                                <td className="py-2.5 pr-4 text-right font-mono">
                                  ${toNum(card.internal_rate).toFixed(2)}
                                </td>
                                <td className="py-2.5 pr-4 text-right font-mono text-muted-foreground">
                                  {card.gsa_rate
                                    ? `$${toNum(card.gsa_rate).toFixed(2)}`
                                    : "--"}
                                </td>
                                <td
                                  className={`py-2.5 pr-4 text-right font-mono font-medium ${positionClass}`}
                                >
                                  ${proposed.toFixed(2)}
                                </td>
                                <td className="py-2.5 pr-4 text-right font-mono text-muted-foreground">
                                  {low ? `$${low.toFixed(0)}` : "--"}
                                </td>
                                <td className="py-2.5 pr-4 text-right font-mono text-muted-foreground">
                                  {card.market_median
                                    ? `$${toNum(card.market_median).toFixed(0)}`
                                    : "--"}
                                </td>
                                <td className="py-2.5 pr-4 text-right font-mono text-muted-foreground">
                                  {high ? `$${high.toFixed(0)}` : "--"}
                                </td>
                                <td className="py-2.5 pr-4 text-center text-muted-foreground">
                                  {card.experience_years || "--"}
                                </td>
                                <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                                  {card.education_requirement || "--"}
                                </td>
                                <td className="py-2.5 pr-4">
                                  {card.clearance_required ? (
                                    <span className="inline-flex items-center rounded-full bg-amber-100 text-amber-700 px-2 py-0.5 text-xs font-medium">
                                      {card.clearance_required}
                                    </span>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">
                                      None
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5">
                                  <span
                                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                      card.is_active
                                        ? "bg-green-100 text-green-700"
                                        : "bg-gray-100 text-gray-500"
                                    }`}
                                  >
                                    {card.is_active ? "Active" : "Inactive"}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Rate positioning legend */}
              <div className="rounded-lg border p-4">
                <h4 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <Info className="h-4 w-4" /> Rate Positioning Guide
                </h4>
                <div className="flex gap-6 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-green-600 font-medium">Green</span>
                    <span className="text-muted-foreground">
                      = Below market (competitive advantage)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-blue-600 font-medium">Blue</span>
                    <span className="text-muted-foreground">
                      = Within market range
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-red-600 font-medium">Red</span>
                    <span className="text-muted-foreground">
                      = Above market (justify with qualifications)
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 5: RISK / SENSITIVITY ANALYSIS
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "sensitivity" && (
            <div className="space-y-6">
              {scenarios.filter(
                (s) =>
                  s.sensitivity_data &&
                  Object.keys(s.sensitivity_data).length > 0
              ).length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <AlertTriangle className="h-10 w-10 text-muted-foreground mb-3" />
                    <p className="text-muted-foreground">
                      No sensitivity analysis data available. Run Monte Carlo
                      analysis on a scenario to see risk distributions.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                scenarios
                  .filter(
                    (s) =>
                      s.sensitivity_data &&
                      Object.keys(s.sensitivity_data).length > 0
                  )
                  .map((s) => {
                    const sd = s.sensitivity_data as Record<string, number>;
                    return (
                      <Card key={s.id}>
                        <CardHeader>
                          <CardTitle className="text-lg">
                            {s.name} &mdash; Sensitivity Analysis
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                            <div className="rounded-lg border p-3 text-center">
                              <p className="text-xs text-muted-foreground">
                                Base Price
                              </p>
                              <p className="text-lg font-bold">
                                {fmt(sd.base_price)}
                              </p>
                            </div>
                            <div className="rounded-lg border p-3 text-center">
                              <p className="text-xs text-muted-foreground">
                                Median (P50)
                              </p>
                              <p className="text-lg font-bold">
                                {fmt(sd.p50)}
                              </p>
                            </div>
                            <div className="rounded-lg border p-3 text-center">
                              <p className="text-xs text-muted-foreground">
                                Std. Deviation
                              </p>
                              <p className="text-lg font-bold">
                                {fmt(sd.std_dev)}
                              </p>
                            </div>
                            <div className="rounded-lg border p-3 text-center">
                              <p className="text-xs text-muted-foreground">
                                Iterations
                              </p>
                              <p className="text-lg font-bold">
                                {sd.iterations?.toLocaleString()}
                              </p>
                            </div>
                          </div>

                          {/* Visual percentile range */}
                          <div>
                            <h4 className="text-sm font-semibold mb-3">
                              Price Distribution (Percentiles)
                            </h4>
                            <div className="relative">
                              <div className="flex items-center gap-1">
                                {[
                                  {
                                    key: "min",
                                    label: "Min",
                                    bg: "bg-red-200",
                                  },
                                  {
                                    key: "p10",
                                    label: "P10",
                                    bg: "bg-orange-200",
                                  },
                                  {
                                    key: "p25",
                                    label: "P25",
                                    bg: "bg-yellow-200",
                                  },
                                  {
                                    key: "p50",
                                    label: "P50",
                                    bg: "bg-green-200",
                                  },
                                  {
                                    key: "p75",
                                    label: "P75",
                                    bg: "bg-yellow-200",
                                  },
                                  {
                                    key: "p90",
                                    label: "P90",
                                    bg: "bg-orange-200",
                                  },
                                  {
                                    key: "max",
                                    label: "Max",
                                    bg: "bg-red-200",
                                  },
                                ].map((p) => (
                                  <div
                                    key={p.key}
                                    className={`flex-1 ${p.bg} rounded p-2 text-center`}
                                  >
                                    <p className="text-[10px] font-medium uppercase text-muted-foreground">
                                      {p.label}
                                    </p>
                                    <p className="text-xs font-semibold">
                                      {sd[p.key] ? fmt(sd[p.key]) : "--"}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="rounded-lg bg-muted/50 p-4 text-sm text-muted-foreground">
                            <p>
                              <strong>Interpretation:</strong> Based on{" "}
                              {sd.iterations?.toLocaleString()} Monte Carlo
                              iterations varying labor hours (8% std dev),
                              fringe (5%), overhead (5%), and G&A (4%) rates,
                              there is a 80% chance the actual price falls
                              between {fmt(sd.p10)} and {fmt(sd.p90)}. The
                              median projected price is {fmt(sd.p50)}.
                            </p>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })
              )}
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 6: PRICING POLICIES
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "policies" && (
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Shield className="h-5 w-5" />
                    Pricing Strategy Framework
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="rounded-lg bg-muted/50 p-4">
                    <p className="text-sm text-muted-foreground">
                      This framework governs how pricing scenarios are generated
                      and evaluated. Each strategy applies a fixed margin to the
                      cost model, then evaluates win probability using a
                      logistic curve against the market median price.
                    </p>
                  </div>

                  {Object.entries(STRATEGY_DESCRIPTIONS).map(
                    ([type, description]) => (
                      <div key={type} className="border rounded-lg p-4">
                        <div className="flex items-center gap-2 mb-2">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border ${STRATEGY_COLORS[type]}`}
                          >
                            {STRATEGY_TYPE_LABELS[type]}
                          </span>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {description}
                        </p>
                      </div>
                    )
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Target className="h-5 w-5" />
                    Win Probability Model
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="rounded-lg bg-muted/50 p-4 text-sm space-y-3">
                    <p>
                      <strong>Model:</strong> Logistic (sigmoid) function
                      mapping price-to-market ratio to win probability.
                    </p>
                    <p className="font-mono text-xs bg-background rounded p-2 border">
                      P(win) = 1 / (1 + e^(k * (price/median - 1)))
                    </p>
                    <p>
                      <strong>Steepness (k):</strong> 5.0 &mdash; Controls how
                      quickly probability drops as price exceeds market median.
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
                      <div className="border rounded p-3">
                        <p className="text-xs text-muted-foreground">
                          20% Below Market
                        </p>
                        <p className="text-lg font-bold text-green-600">
                          ~73% P(Win)
                        </p>
                      </div>
                      <div className="border rounded p-3">
                        <p className="text-xs text-muted-foreground">
                          At Market Median
                        </p>
                        <p className="text-lg font-bold text-blue-600">
                          ~50% P(Win)
                        </p>
                      </div>
                      <div className="border rounded p-3">
                        <p className="text-xs text-muted-foreground">
                          20% Above Market
                        </p>
                        <p className="text-lg font-bold text-red-600">
                          ~27% P(Win)
                        </p>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Layers className="h-5 w-5" />
                    Cost Build-Up Methodology
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4 text-sm">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="border rounded-lg p-4">
                        <h4 className="font-semibold mb-2">
                          Direct Cost Elements
                        </h4>
                        <ul className="space-y-1.5 text-muted-foreground">
                          <li>
                            <strong>Direct Labor:</strong> Hours x loaded rate
                            per labor category from rate cards
                          </li>
                          <li>
                            <strong>ODCs:</strong> Equipment, licenses,
                            software, facilities not covered by overhead
                          </li>
                          <li>
                            <strong>Subcontractors:</strong> Negotiated
                            subcontract costs for teaming partners
                          </li>
                          <li>
                            <strong>Travel:</strong> Per diem, airfare, local
                            transport per FAR/JTR rates
                          </li>
                          <li>
                            <strong>Materials:</strong> Consumable supplies and
                            materials
                          </li>
                        </ul>
                      </div>
                      <div className="border rounded-lg p-4">
                        <h4 className="font-semibold mb-2">
                          Indirect Rate Pools
                        </h4>
                        <ul className="space-y-1.5 text-muted-foreground">
                          <li>
                            <strong>Fringe Benefits:</strong> FICA, health/dental/vision, PTO, retirement (401k match), workers comp, life & disability
                          </li>
                          <li>
                            <strong>Overhead:</strong> Facilities, IT infrastructure, indirect labor (management, QA), training, B&P unallowable costs
                          </li>
                          <li>
                            <strong>G&A:</strong> Executive compensation, legal, finance, HR, corporate insurance, facilities (HQ)
                          </li>
                        </ul>
                      </div>
                    </div>

                    <div className="border rounded-lg p-4">
                      <h4 className="font-semibold mb-2">
                        Cost Formula
                      </h4>
                      <div className="font-mono text-xs bg-muted/50 rounded p-3 space-y-1">
                        <p>
                          Loaded Labor = Direct Labor x (1 + Fringe Rate +
                          Overhead Rate)
                        </p>
                        <p>
                          Subtotal = Loaded Labor + ODCs + Subs + Travel +
                          Materials
                        </p>
                        <p>Total Cost = Subtotal x (1 + G&A Rate)</p>
                        <p>Total Price = Total Cost x (1 + Profit Margin)</p>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <BarChart3 className="h-5 w-5" />
                    Market Intelligence Sources
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-sm text-muted-foreground space-y-2">
                    <p>
                      Market pricing intelligence is derived from the following
                      sources, in priority order:
                    </p>
                    <ol className="list-decimal pl-5 space-y-1">
                      <li>
                        <strong>GSA Schedule rates</strong> &mdash; Published
                        contract ceiling rates from GSA Advantage for equivalent
                        SINs
                      </li>
                      <li>
                        <strong>FPDS contract data</strong> &mdash; Historical
                        award data from the Federal Procurement Data System
                      </li>
                      <li>
                        <strong>Internal rate cards</strong> &mdash; Company
                        historical rates and market research
                      </li>
                      <li>
                        <strong>Opportunity estimated value</strong> &mdash;
                        Government budget estimate from SAM.gov listing
                      </li>
                      <li>
                        <strong>Default uplift</strong> &mdash; 15% above total
                        cost (fallback when no market data exists)
                      </li>
                    </ol>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* ════════════════════════════════════════════════════════════════
               TAB 7: APPROVALS
             ════════════════════════════════════════════════════════════════ */}
          {activeTab === "approvals" && (
            <ApprovalsTab
              scenarios={scenarios}
              approvals={approvals}
              dealFilter={dealFilter}
              onRefresh={fetchData}
            />
          )}
        </>
      )}
    </div>
  );
}
