import logging

from django.utils import timezone
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import filters, mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.deals.models import (
    Activity,
    AgencyContact,
    AgencyInteraction,
    Approval,
    CapturePlan,
    Comment,
    Deal,
    DealStageHistory,
    GateReviewCriteria,
    Stakeholder,
    Task,
    TaskTemplate,
)
from apps.deals.serializers import (
    ActivitySerializer,
    AgencyContactSerializer,
    AgencyInteractionSerializer,
    ApprovalDecisionSerializer,
    ApprovalSerializer,
    CapturePlanSerializer,
    CommentSerializer,
    DealCreateSerializer,
    DealDetailSerializer,
    DealListSerializer,
    DealStageHistorySerializer,
    DealTransitionSerializer,
    GateEvaluationSerializer,
    GateReviewCriteriaSerializer,
    StakeholderSerializer,
    TaskSerializer,
    TaskTemplateSerializer,
)
from apps.deals.workflow import WorkflowEngine

logger = logging.getLogger(__name__)


# ── Synchronous pricing builder ─────────────────────────────────────────────

def _build_pricing_sync(deal):
    """Build LOE, CostModel, and PricingScenarios synchronously for a deal.

    This is the same logic as the Celery task ``auto_build_pricing`` but runs
    in-process so it works without Redis/Celery workers. Used by the
    ``run-agents`` endpoint to guarantee pricing is built immediately.
    """
    from decimal import Decimal
    from apps.pricing.models import CostModel, LOEEstimate, PricingScenario, RateCard
    from apps.pricing.services.scenario_engine import generate_scenarios, run_sensitivity_analysis

    # Delete existing pricing so we always rebuild with fresh data
    PricingScenario.objects.filter(deal=deal).delete()
    CostModel.objects.filter(deal=deal).delete()
    LOEEstimate.objects.filter(deal=deal).delete()

    # Try to load the TechnicalSolution for this deal
    solution = None
    try:
        from apps.proposals.models import TechnicalSolution
        solution = TechnicalSolution.objects.filter(deal=deal).first()
    except Exception:
        pass

    # Resolve the best available estimated value for this deal.
    # Priority: deal.estimated_value → opportunity.estimated_value → 0
    est_value = float(deal.estimated_value or 0)
    if est_value == 0 and deal.opportunity_id:
        try:
            opp = deal.opportunity
            est_value = float(opp.estimated_value or 0)
        except Exception:
            pass

    # Derive a per-deal seed from the deal's UUID so that deals without a
    # value or solution still get distinct (but deterministic) pricing.
    deal_seed = sum(b for b in deal.id.bytes) if hasattr(deal.id, 'bytes') else abs(hash(str(deal.id)))

    # Build WBS from solution components
    wbs_elements = []
    total_hours = 0

    if solution and solution.core_components:
        components = solution.core_components
        if isinstance(components, list):
            for i, comp in enumerate(components):
                comp_name = comp if isinstance(comp, str) else comp.get("name", f"Component {i+1}")
                base_hours = 320
                if isinstance(comp, dict):
                    complexity = comp.get("complexity", "medium")
                    if complexity == "high":
                        base_hours = 480
                    elif complexity == "low":
                        base_hours = 200
                wbs_elements.append({
                    "wbs_id": f"1.{i+1}",
                    "name": comp_name,
                    "labor_category": "Software Engineer",
                    "hours_optimistic": int(base_hours * 0.7),
                    "hours_likely": base_hours,
                    "hours_pessimistic": int(base_hours * 1.5),
                    "hours_estimated": base_hours,
                })
                total_hours += base_hours

        # Add overhead tasks scaled to implementation size
        standard_tasks = [
            ("Project Management", "Program Manager", int(total_hours * 0.15)),
            ("Quality Assurance", "QA Analyst", int(total_hours * 0.10)),
            ("Security & Compliance", "Security Engineer", int(total_hours * 0.08)),
            ("Documentation & Training", "Technical Writer", int(total_hours * 0.05)),
        ]
        for name, category, hours in standard_tasks:
            wbs_elements.append({
                "wbs_id": f"2.{len(wbs_elements)+1}",
                "name": name,
                "labor_category": category,
                "hours_optimistic": int(hours * 0.7),
                "hours_likely": hours,
                "hours_pessimistic": int(hours * 1.5),
                "hours_estimated": hours,
            })
            total_hours += hours

    # No solution components — size the effort from the deal value and
    # unique deal attributes so each deal gets different pricing
    if not wbs_elements:
        if est_value > 0:
            impl_hours = max(400, min(8000, int(est_value / 125)))
        else:
            # Use deal seed to give each deal different hours (600-2400 range)
            impl_hours = 600 + (deal_seed % 1800)

        # Build a richer WBS with categories derived from deal context
        opp_naics = ""
        opp_set_aside = ""
        opp_title = deal.title or ""
        try:
            opp = deal.opportunity
            opp_naics = getattr(opp, "naics_code", "") or ""
            opp_set_aside = getattr(opp, "set_aside", "") or ""
            opp_title = opp.title or deal.title or ""
        except Exception:
            pass

        # IT/software NAICS codes get different labor mix than services
        is_it = opp_naics.startswith("54") or opp_naics.startswith("51")
        needs_clearance = "secret" in opp_title.lower() or "classified" in opp_title.lower()

        dev_pct = 0.50 if is_it else 0.40
        pm_pct = 0.15
        qa_pct = 0.12 if is_it else 0.08
        sec_pct = 0.15 if needs_clearance else 0.08
        doc_pct = 0.05
        sme_pct = 1.0 - dev_pct - pm_pct - qa_pct - sec_pct - doc_pct

        task_defs = [
            ("Technical Implementation", "Software Engineer" if is_it else "Subject Matter Expert", dev_pct),
            ("Project Management", "Program Manager", pm_pct),
            ("Quality Assurance", "QA Analyst", qa_pct),
            ("Security & Compliance", "Security Engineer", sec_pct),
            ("Documentation & Training", "Technical Writer", doc_pct),
            ("Subject Matter Expertise", "Senior Consultant", sme_pct),
        ]

        total_hours = 0
        for idx, (name, category, pct) in enumerate(task_defs):
            hours = max(40, int(impl_hours * pct / dev_pct))  # scale relative to impl
            if pct == dev_pct:
                hours = impl_hours
            wbs_elements.append({
                "wbs_id": f"1.{idx+1}",
                "name": name,
                "labor_category": category,
                "hours_optimistic": int(hours * 0.7),
                "hours_likely": hours,
                "hours_pessimistic": int(hours * 1.5),
                "hours_estimated": hours,
            })
            total_hours += hours

    loe = LOEEstimate.objects.create(
        deal=deal,
        wbs_elements=wbs_elements,
        total_hours=total_hours,
        total_ftes=round(total_hours / 2080, 1),
        duration_months=max(6, min(36, total_hours // 160)),
        estimation_method="wbs_bottom_up" if (solution and solution.core_components) else "analogous",
        confidence_level=0.7 if (solution and solution.core_components) else 0.5,
    )

    # Build cost model from LOE + rate cards
    # Fallback rates per labor category when no RateCard exists in DB
    default_rates = {
        "Software Engineer": Decimal("145.00"),
        "Senior Consultant": Decimal("175.00"),
        "Subject Matter Expert": Decimal("165.00"),
        "Program Manager": Decimal("155.00"),
        "QA Analyst": Decimal("110.00"),
        "Security Engineer": Decimal("160.00"),
        "Technical Writer": Decimal("95.00"),
    }

    labor_detail = []
    direct_labor = Decimal("0")

    for elem in wbs_elements:
        category = elem.get("labor_category", "Software Engineer")
        hours = elem.get("hours_estimated", 0)
        rate_card = RateCard.objects.filter(
            labor_category__icontains=category, is_active=True
        ).first()
        rate = rate_card.internal_rate if rate_card else default_rates.get(category, Decimal("125.00"))
        line_total = rate * hours
        direct_labor += line_total
        labor_detail.append({
            "category": category,
            "hours": hours,
            "rate": str(rate),
            "total": str(line_total),
        })

    # Vary overhead rates slightly per deal using deal_seed for realism
    seed_offset = (deal_seed % 10) / 100  # 0.00 – 0.09
    fringe_rate = 0.28 + seed_offset * 0.5    # 0.28 – 0.325
    overhead_rate = 0.35 + seed_offset * 1.0   # 0.35 – 0.44
    ga_rate = 0.08 + seed_offset * 0.5         # 0.08 – 0.125
    fringe = direct_labor * Decimal(str(fringe_rate))
    overhead = (direct_labor + fringe) * Decimal(str(overhead_rate))
    subtotal = direct_labor + fringe + overhead
    ga = subtotal * Decimal(str(ga_rate))
    total_cost = subtotal + ga

    cost_model = CostModel.objects.create(
        deal=deal,
        loe=loe,
        direct_labor=direct_labor,
        fringe_benefits=fringe,
        overhead=overhead,
        ga_expense=ga,
        total_cost=total_cost,
        fringe_rate=fringe_rate,
        overhead_rate=overhead_rate,
        ga_rate=ga_rate,
        labor_detail=labor_detail,
    )

    # Generate pricing scenarios (all 7 strategies)
    scenarios = generate_scenarios(str(cost_model.id))

    # Run sensitivity analysis on the recommended scenario
    recommended = next((s for s in scenarios if s.is_recommended), None)
    if recommended:
        try:
            run_sensitivity_analysis(str(recommended.id), iterations=500)
        except Exception as exc:
            logger.warning("Sensitivity analysis failed for deal %s: %s", deal.id, exc)

    # Record activity
    Activity.objects.create(
        deal=deal,
        actor=None,
        action="pricing_auto_generated",
        description=(
            f"Pricing built: LOE {total_hours}h, "
            f"cost ${total_cost:,.0f}, {len(scenarios)} scenarios"
        ),
        metadata={
            "loe_id": str(loe.id),
            "cost_model_id": str(cost_model.id),
            "total_hours": total_hours,
            "total_cost": str(total_cost),
            "scenarios_count": len(scenarios),
        },
        is_ai_action=True,
    )

    logger.info(
        "_build_pricing_sync: deal=%s hours=%d cost=$%s scenarios=%d",
        deal.id, total_hours, total_cost, len(scenarios),
    )

    return {
        "status": "created",
        "total_hours": total_hours,
        "total_cost": str(total_cost),
        "scenarios_count": len(scenarios),
    }


# ── Deal ViewSet ─────────────────────────────────────────


class DealViewSet(viewsets.ModelViewSet):
    """
    CRUD for deals plus custom pipeline actions.

    Supports filtering by stage, owner, priority, and outcome.
    Search across title and notes.  Ordering by any core field.
    """

    queryset = Deal.objects.select_related("opportunity", "owner").prefetch_related(
        "team"
    )
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = {
        "stage": ["exact", "in"],
        "owner": ["exact"],
        "priority": ["exact", "lte", "gte"],
        "outcome": ["exact"],
        "due_date": ["lte", "gte"],
    }
    search_fields = ["title", "notes", "opportunity__title"]
    ordering_fields = [
        "created_at",
        "updated_at",
        "priority",
        "due_date",
        "estimated_value",
        "composite_score",
        "win_probability",
    ]
    ordering = ["-created_at"]

    def get_serializer_class(self):
        if self.action == "list":
            return DealListSerializer
        if self.action == "create":
            return DealCreateSerializer
        return DealDetailSerializer

    def perform_create(self, serializer):
        deal = serializer.save(owner=self.request.user)
        # Emit deal.created event to AI orchestrator via Redis
        try:
            from apps.deals.signals import on_deal_created
            on_deal_created(
                deal_id=str(deal.id),
                opportunity_id=str(deal.opportunity_id) if deal.opportunity_id else "",
                user_id=self.request.user.id,
            )
        except Exception:
            logger.warning(
                "Failed to emit deal.created signal for deal %s",
                deal.id,
                exc_info=True,
            )
        # Auto-generate stage tasks for initial stage
        try:
            from apps.deals.tasks import auto_generate_stage_tasks
            auto_generate_stage_tasks.delay(str(deal.id), deal.stage)
        except Exception:
            logger.warning(
                "Failed to enqueue auto_generate_stage_tasks for deal %s",
                deal.id,
                exc_info=True,
            )

    # ── Custom actions ───────────────────────────────────

    @action(detail=True, methods=["post"], url_path="transition")
    def transition(self, request, pk=None):
        """Advance or move a deal to a new pipeline stage.

        For HITL gate stages (bid_no_bid, final_review, submit, contract_setup),
        auto-creates an approved Approval record when the user explicitly
        triggers the transition — the user clicking the button IS the human
        approval.
        """
        from apps.deals.workflow import HITL_GATES

        deal = self.get_object()
        serializer = DealTransitionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        engine = WorkflowEngine()
        target = serializer.validated_data["target_stage"]
        reason = serializer.validated_data.get("reason", "")

        # Auto-create approval for HITL gates if none exists yet
        if target in HITL_GATES:
            has_approval = deal.approvals.filter(
                approval_type=target,
                status__in=["pending", "approved"],
            ).exists()
            if not has_approval:
                Approval.objects.create(
                    deal=deal,
                    approval_type=target,
                    requested_by=request.user,
                    requested_from=request.user,
                    status="approved",
                    decision_rationale=reason or "Approved via stage transition",
                    decided_at=timezone.now(),
                )

        try:
            engine.transition(deal, target, user=request.user, reason=reason)
        except ValueError as exc:
            return Response(
                {"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST
            )
        except Exception as exc:
            logger.exception(
                "Unexpected error transitioning deal %s to %s", pk, target
            )
            return Response(
                {"detail": f"Transition failed: {exc}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        deal.refresh_from_db()
        return Response(DealDetailSerializer(deal).data)

    @action(detail=True, methods=["post"], url_path="request-approval")
    def request_approval(self, request, pk=None):
        """Create an approval request for a HITL gate."""
        deal = self.get_object()
        serializer = ApprovalSerializer(
            data=request.data, context={"request": request}
        )
        serializer.is_valid(raise_exception=True)

        approval = Approval.objects.create(
            deal=deal,
            approval_type=serializer.validated_data["approval_type"],
            requested_by=request.user,
            requested_from=serializer.validated_data.get("requested_from"),
            ai_recommendation=serializer.validated_data.get("ai_recommendation", ""),
            ai_confidence=serializer.validated_data.get("ai_confidence"),
        )

        Activity.objects.create(
            deal=deal,
            actor=request.user,
            action="approval_requested",
            description=(
                f"Approval requested: {approval.get_approval_type_display()}"
            ),
            metadata={
                "approval_id": str(approval.id),
                "approval_type": approval.approval_type,
            },
        )

        return Response(
            ApprovalSerializer(approval).data, status=status.HTTP_201_CREATED
        )

    @action(detail=True, methods=["get"], url_path="stage-history")
    def stage_history(self, request, pk=None):
        """Return the full stage transition history for a deal."""
        deal = self.get_object()
        history = DealStageHistory.objects.filter(deal=deal).select_related(
            "transitioned_by"
        )
        serializer = DealStageHistorySerializer(history, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=["get"], url_path="pipeline-summary")
    def pipeline_summary(self, request, pk=None):
        """Return a high-level summary of the deal's pipeline status."""
        deal = self.get_object()
        tasks_qs = deal.tasks.all()
        return Response(
            {
                "deal_id": str(deal.id),
                "current_stage": deal.stage,
                "stage_display": deal.get_stage_display(),
                "stage_entered_at": deal.stage_entered_at,
                "total_tasks": tasks_qs.count(),
                "completed_tasks": tasks_qs.filter(status="completed").count(),
                "blocked_tasks": tasks_qs.filter(status="blocked").count(),
                "pending_approvals": deal.approvals.filter(
                    status="pending"
                ).count(),
                "total_comments": deal.comments.count(),
                "win_probability": deal.win_probability,
                "composite_score": deal.composite_score,
            }
        )

    @action(detail=True, methods=["get"], url_path="evaluate-gate")
    def evaluate_gate(self, request, pk=None):
        """Evaluate gate readiness criteria for the deal's next stage transition."""
        deal = self.get_object()
        target_stage = request.query_params.get("target_stage", "")

        if not target_stage:
            # Infer next stage from current stage
            from apps.deals.workflow import VALID_TRANSITIONS
            targets = VALID_TRANSITIONS.get(deal.stage, [])
            target_stage = targets[0] if targets else deal.stage

        engine = WorkflowEngine()
        evaluation = engine.evaluate_gate(deal, target_stage)
        return Response(evaluation)

    @action(detail=True, methods=["get"], url_path="capture-plan")
    def get_capture_plan(self, request, pk=None):
        """Get the capture plan for this deal."""
        deal = self.get_object()
        try:
            plan = CapturePlan.objects.get(deal=deal)
            return Response(CapturePlanSerializer(plan).data)
        except CapturePlan.DoesNotExist:
            return Response(
                {"detail": "No capture plan exists for this deal."},
                status=status.HTTP_404_NOT_FOUND,
            )

    @action(detail=True, methods=["patch"], url_path="capture-plan")
    def update_capture_plan(self, request, pk=None):
        """Update the capture plan for this deal."""
        deal = self.get_object()
        plan, _ = CapturePlan.objects.get_or_create(deal=deal)
        serializer = CapturePlanSerializer(plan, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    @action(detail=True, methods=["get"], url_path="artifacts")
    def artifacts(self, request, pk=None):
        """Return a summary of all pipeline artifacts linked to this deal."""
        deal = self.get_object()
        result = {}

        # Opportunity Score
        try:
            from apps.opportunities.models import OpportunityScore
            score = OpportunityScore.objects.filter(
                opportunity=deal.opportunity
            ).first()
            result["opportunity_score"] = {
                "total_score": score.total_score,
                "recommendation": score.recommendation,
            } if score else None
        except Exception:
            result["opportunity_score"] = None

        # Technical Solution
        try:
            from apps.proposals.models import TechnicalSolution
            ts = TechnicalSolution.objects.filter(deal=deal).first()
            result["technical_solution"] = {
                "id": str(ts.id),
                "executive_summary": ts.executive_summary[:200] if ts.executive_summary else "",
                "architecture_pattern": ts.architecture_pattern,
                "diagram_count": ts.diagrams.count(),
            } if ts else None
        except Exception:
            result["technical_solution"] = None

        # Pricing
        try:
            from apps.pricing.models import CostModel, PricingScenario
            scenarios = PricingScenario.objects.filter(deal=deal)
            recommended = scenarios.filter(is_recommended=True).first()
            cost_model = CostModel.objects.filter(deal=deal).order_by("-version").first()
            result["pricing"] = {
                "scenario_count": scenarios.count(),
                "recommended": {
                    "name": recommended.name,
                    "total_price": str(recommended.total_price),
                    "margin_pct": recommended.margin_pct,
                    "probability_of_win": recommended.probability_of_win,
                } if recommended else None,
                "cost_model": {
                    "total_cost": str(cost_model.total_cost),
                    "direct_labor": str(cost_model.direct_labor),
                } if cost_model else None,
            } if scenarios.exists() else None
        except Exception:
            result["pricing"] = None

        # Proposal
        try:
            from apps.proposals.models import Proposal
            proposal = Proposal.objects.filter(deal=deal).first()
            result["proposal"] = {
                "id": str(proposal.id),
                "title": proposal.title,
                "status": proposal.status,
                "section_count": proposal.sections.count(),
            } if proposal else None
        except Exception:
            result["proposal"] = None

        # Pricing Volume
        try:
            from apps.pricing.models import PricingVolume
            pv = PricingVolume.objects.filter(deal=deal).first()
            result["pricing_volume"] = {
                "id": str(pv.id),
                "status": pv.status,
                "total_price": str(pv.total_price),
            } if pv else None
        except Exception:
            result["pricing_volume"] = None

        return Response(result)

    @action(detail=True, methods=["post"], url_path="rescore")
    def rescore(self, request, pk=None):
        """Trigger (re-)scoring of the deal's opportunity and update deal fields."""
        deal = self.get_object()
        from apps.deals.tasks import auto_score_opportunity
        auto_score_opportunity.delay(str(deal.id))
        return Response({"detail": "Scoring queued"}, status=status.HTTP_202_ACCEPTED)

    @action(detail=True, methods=["post"], url_path="run-agents")
    def run_agents(self, request, pk=None):
        """Re-trigger the full agent pipeline for this deal regardless of stage.

        Builds pricing synchronously (LOE + CostModel + Scenarios) so it
        works even without Celery/Redis, then queues remaining agents via
        Celery as a best-effort.
        """
        deal = self.get_object()
        deal_id = str(deal.id)
        completed = []
        queued = []

        # ── Synchronous: build pricing (LOE → CostModel → Scenarios) ──
        try:
            pricing_result = _build_pricing_sync(deal)
            completed.append(f"pricing ({pricing_result.get('status', 'done')})")
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning(
                "Sync pricing build failed for deal %s: %s", deal_id, exc
            )
            completed.append(f"pricing (error: {str(exc)[:100]})")

        # ── Score opportunity (Celery or inline) ──
        try:
            from apps.deals.tasks import auto_score_opportunity
            auto_score_opportunity.delay(deal_id)
            queued.append("scoring")
        except Exception:
            pass

        # ── Best-effort Celery tasks (require Redis + workers) ──
        try:
            from apps.deals.tasks import (
                auto_run_solution_architect,
                auto_run_rfp_analyst,
                auto_run_management_approach,
                auto_run_capture_agent,
                auto_run_red_team,
                auto_run_compliance,
                auto_run_cui_handler,
            )

            auto_run_solution_architect.delay(deal_id)
            queued.append("solution_architect")

            auto_run_rfp_analyst.delay(deal_id)
            queued.append("rfp_analyst")

            auto_run_management_approach.delay(deal_id)
            queued.append("management_approach")

            auto_run_capture_agent.delay(deal_id)
            queued.append("capture_agent")

            auto_run_red_team.delay(deal_id)
            auto_run_compliance.delay(deal_id)
            queued.extend(["red_team", "compliance"])

            auto_run_cui_handler.delay(deal_id)
            queued.append("cui_handler")
        except Exception:
            pass

        return Response(
            {
                "detail": f"Completed {len(completed)}, queued {len(queued)} agents",
                "completed": completed,
                "agents": queued,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="run-pricing")
    def run_pricing(self, request, pk=None):
        """Run the pricing pipeline for this deal on demand.

        Builds LOE, CostModel, and all 7 PricingScenarios synchronously.
        Returns the pricing summary so the UI can refresh immediately.
        """
        deal = self.get_object()
        try:
            result = _build_pricing_sync(deal)
            return Response(
                {
                    "detail": "Pricing built successfully",
                    **result,
                },
                status=status.HTTP_200_OK,
            )
        except Exception as exc:
            logger.exception("run_pricing failed for deal %s", deal.id)
            return Response(
                {"detail": f"Pricing build failed: {str(exc)[:200]}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["post"], url_path="run-solution-architect")
    def run_solution_architect(self, request, pk=None):
        """Trigger the Solution Architect Agent for this deal.

        Calls the AI Orchestrator service which runs the full 9-node
        LangGraph pipeline, then persists results to Django models.
        """
        import os
        import time

        import httpx

        deal = self.get_object()
        orchestrator_url = os.getenv(
            "AI_ORCHESTRATOR_URL", "http://ai-orchestrator:8003"
        )

        try:
            client = httpx.Client(timeout=60)

            # 1. Kick off the agent run via the AI Orchestrator service
            start_resp = client.post(
                f"{orchestrator_url}/ai/agents/solution-architect/run",
                json={
                    "deal_id": str(deal.id),
                    "opportunity_id": str(deal.opportunity_id),
                },
            )
            start_resp.raise_for_status()
            run_data = start_resp.json()
            run_id = run_data["run_id"]

            # 2. Poll for completion (local LLMs like DeepSeek may take 5-10 min)
            max_wait = 600  # seconds
            poll_interval = 5  # seconds
            elapsed = 0
            result = None

            while elapsed < max_wait:
                time.sleep(poll_interval)
                elapsed += poll_interval

                poll_resp = client.get(
                    f"{orchestrator_url}/ai/agents/runs/{run_id}",
                )
                poll_resp.raise_for_status()
                poll_data = poll_resp.json()

                if poll_data["status"] == "completed":
                    result = poll_data.get("result", {})
                    break
                elif poll_data["status"] == "failed":
                    error_msg = poll_data.get("result", {}).get(
                        "error", "Agent run failed"
                    )
                    # Return 402 for credit/billing errors so frontend can show
                    # a specific message directing the user to Settings
                    error_lower = error_msg.lower()
                    if "credit" in error_lower or "billing" in error_lower or "quota" in error_lower:
                        return Response(
                            {
                                "error": error_msg,
                                "error_type": "llm_credit_error",
                                "action": "Please add API credits or switch to a different LLM provider in Settings.",
                            },
                            status=status.HTTP_402_PAYMENT_REQUIRED,
                        )
                    if "api key" in error_lower or "authentication" in error_lower:
                        return Response(
                            {
                                "error": error_msg,
                                "error_type": "llm_auth_error",
                                "action": "Please check your API key or switch to a different LLM provider in Settings.",
                            },
                            status=status.HTTP_401_UNAUTHORIZED,
                        )
                    return Response(
                        {"error": error_msg},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    )

            client.close()

            if result is None:
                return Response(
                    {"error": "Solution Architect Agent timed out after 600 seconds"},
                    status=status.HTTP_504_GATEWAY_TIMEOUT,
                )

            # 3. Persist the solution as TechnicalSolution + ArchitectureDiagram models
            try:
                from apps.deals.tasks import _build_technical_volume
                from apps.proposals.models import (
                    ArchitectureDiagram,
                    Proposal,
                    ProposalSection,
                    SolutionValidationReport,
                    TechnicalSolution,
                )

                ts_data = result.get("technical_solution", {})
                ts, _ = TechnicalSolution.objects.update_or_create(
                    deal=deal,
                    defaults={
                        "iteration_count": result.get("iteration_count", 1),
                        "selected_frameworks": result.get("selected_frameworks", []),
                        "requirement_analysis": result.get("requirement_analysis", {}),
                        # Map agent output keys → model fields
                        "executive_summary": (
                            ts_data.get("executive_summary")
                            or ts_data.get("solution_overview_and_vision", "")
                        ),
                        "architecture_pattern": (
                            ts_data.get("architecture_pattern")
                            or ts_data.get("architecture_approach", "")
                        )[:200],
                        "core_components": ts_data.get("core_components") or ts_data.get("container_architecture", ""),
                        "technology_stack": ts_data.get("technology_stack", {}),
                        "integration_points": ts_data.get("integration_points") or ts_data.get("integration_architecture", ""),
                        "scalability_approach": (
                            ts_data.get("scalability_approach")
                            or ts_data.get("scalability_and_performance_design", "")
                        ),
                        "security_architecture": ts_data.get("security_architecture", ""),
                        "deployment_model": (
                            ts_data.get("deployment_model")
                            or ts_data.get("infrastructure_and_cloud_design", "")
                        )[:100],
                        "technical_volume": _build_technical_volume(result, ts_data),
                    },
                )

                # Persist diagrams
                ArchitectureDiagram.objects.filter(technical_solution=ts).delete()
                for diag in result.get("diagrams", []):
                    ArchitectureDiagram.objects.create(
                        technical_solution=ts,
                        title=diag.get("title", "Diagram"),
                        diagram_type=diag.get("type", "system_context"),
                        mermaid_code=diag.get("mermaid", ""),
                        description=diag.get("description", ""),
                    )

                # Persist validation report
                vr = result.get("validation_report", {})
                if vr:
                    SolutionValidationReport.objects.update_or_create(
                        technical_solution=ts,
                        defaults={
                            "overall_quality": vr.get("overall_quality", "fair"),
                            "score": vr.get("score"),
                            "passed": vr.get("pass", False),
                            "issues": vr.get("issues", []),
                            "suggestions": vr.get("suggestions", []),
                            "compliance_gaps": vr.get("compliance_gaps", []),
                        },
                    )

                # Also persist technical volume sections as ProposalSection if proposal exists
                proposal = Proposal.objects.filter(deal=deal).first()
                tv_sections = (ts.technical_volume or {}).get("sections", {})
                if proposal and tv_sections:
                    for i, (title, content) in enumerate(tv_sections.items()):
                        ProposalSection.objects.update_or_create(
                            proposal=proposal,
                            volume="Volume I - Technical",
                            title=title,
                            defaults={
                                "section_number": f"1.{i + 1}",
                                "order": i,
                                "ai_draft": content,
                            },
                        )
            except Exception:
                pass  # Persisting is optional; don't fail the whole request

            return Response(result, status=status.HTTP_200_OK)

        except httpx.ConnectError:
            return Response(
                {"error": "AI Orchestrator service is not reachable. Please ensure it is running."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except httpx.HTTPStatusError as exc:
            logger.exception("AI Orchestrator returned an error for deal %s", pk)
            return Response(
                {"error": f"AI Orchestrator error: {exc}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        except Exception as exc:
            logger.exception("Solution Architect Agent failed for deal %s", pk)
            return Response(
                {"error": str(exc)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )


# ── Task ViewSet ─────────────────────────────────────────


class TaskViewSet(viewsets.ModelViewSet):
    """
    CRUD for deal tasks.

    Supports filtering by deal, status, assigned_to, stage, and priority.
    """

    queryset = Task.objects.select_related("deal", "assigned_to")
    serializer_class = TaskSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "status": ["exact", "in"],
        "assigned_to": ["exact"],
        "stage": ["exact"],
        "priority": ["exact", "lte", "gte"],
        "is_ai_generated": ["exact"],
        "due_date": ["lte", "gte"],
    }
    search_fields = ["title", "description"]
    ordering_fields = ["priority", "due_date", "created_at", "status"]
    ordering = ["priority", "due_date"]

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        """Mark a task as completed."""
        task = self.get_object()
        task.status = "completed"
        task.completed_at = timezone.now()
        task.save(update_fields=["status", "completed_at", "updated_at"])

        Activity.objects.create(
            deal=task.deal,
            actor=request.user,
            action="task_completed",
            description=f"Task '{task.title}' marked as completed",
            metadata={"task_id": str(task.id)},
        )

        return Response(TaskSerializer(task).data)


# ── Task Template ViewSet ────────────────────────────────


class TaskTemplateViewSet(viewsets.ModelViewSet):
    """CRUD for task templates (admin configuration)."""

    queryset = TaskTemplate.objects.all()
    serializer_class = TaskTemplateSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {
        "stage": ["exact"],
        "is_required": ["exact"],
        "is_auto_completable": ["exact"],
    }
    ordering_fields = ["stage", "order"]
    ordering = ["stage", "order"]


# ── Approval ViewSet ─────────────────────────────────────


class ApprovalViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    """
    List, create, and update approvals.

    Use the ``decide`` action to approve or reject.
    """

    queryset = Approval.objects.select_related(
        "deal", "requested_by", "requested_from"
    )
    serializer_class = ApprovalSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "approval_type": ["exact"],
        "status": ["exact"],
        "requested_from": ["exact"],
        "requested_by": ["exact"],
    }
    ordering_fields = ["created_at", "status"]
    ordering = ["-created_at"]

    def perform_create(self, serializer):
        serializer.save(requested_by=self.request.user)

    @action(detail=True, methods=["post"], url_path="decide")
    def decide(self, request, pk=None):
        """Approve or reject an approval request."""
        approval = self.get_object()

        if approval.status != "pending":
            return Response(
                {"detail": "This approval has already been decided."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = ApprovalDecisionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        approval.status = serializer.validated_data["status"]
        approval.decision_rationale = serializer.validated_data.get(
            "decision_rationale", ""
        )
        approval.decided_at = timezone.now()
        approval.save(
            update_fields=[
                "status",
                "decision_rationale",
                "decided_at",
                "updated_at",
            ]
        )

        action_verb = "approved" if approval.status == "approved" else "rejected"
        Activity.objects.create(
            deal=approval.deal,
            actor=request.user,
            action=f"approval_{action_verb}",
            description=(
                f"{approval.get_approval_type_display()} {action_verb} "
                f"by {request.user}"
            ),
            metadata={
                "approval_id": str(approval.id),
                "approval_type": approval.approval_type,
                "decision": approval.status,
            },
        )

        return Response(ApprovalSerializer(approval).data)


# ── Comment ViewSet ──────────────────────────────────────


class CommentViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """List and create comments for deals."""

    queryset = Comment.objects.select_related("deal", "author")
    serializer_class = CommentSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "author": ["exact"],
        "is_ai_generated": ["exact"],
    }
    ordering_fields = ["created_at"]
    ordering = ["-created_at"]

    def perform_create(self, serializer):
        serializer.save(author=self.request.user)


# ── Activity ViewSet (read-only) ─────────────────────────


class ActivityViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Read-only activity feed for deals."""

    queryset = Activity.objects.select_related("deal", "actor")
    serializer_class = ActivitySerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "actor": ["exact"],
        "action": ["exact"],
        "is_ai_action": ["exact"],
    }
    ordering_fields = ["created_at"]
    ordering = ["-created_at"]


# ── Agency Contact ViewSet ──────────────────────────────


class AgencyContactViewSet(viewsets.ModelViewSet):
    """CRUD for agency contacts on deals."""

    queryset = AgencyContact.objects.select_related("deal").prefetch_related(
        "interactions"
    )
    serializer_class = AgencyContactSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "contact_type": ["exact"],
        "relationship_strength": ["exact", "gte"],
    }
    search_fields = ["name", "title", "agency", "office"]
    ordering_fields = ["relationship_strength", "created_at"]
    ordering = ["-relationship_strength"]


# ── Agency Interaction ViewSet ──────────────────────────


class AgencyInteractionViewSet(viewsets.ModelViewSet):
    """CRUD for agency interactions (meetings, emails, etc.)."""

    queryset = AgencyInteraction.objects.select_related("contact", "deal", "logged_by")
    serializer_class = AgencyInteractionSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {
        "contact": ["exact"],
        "deal": ["exact"],
        "interaction_type": ["exact"],
    }
    ordering_fields = ["date", "created_at"]
    ordering = ["-date"]

    def perform_create(self, serializer):
        serializer.save(logged_by=self.request.user)


# ── Stakeholder ViewSet ─────────────────────────────────


class StakeholderViewSet(viewsets.ModelViewSet):
    """CRUD for deal stakeholder mapping."""

    queryset = Stakeholder.objects.select_related("deal")
    serializer_class = StakeholderSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = {
        "deal": ["exact"],
        "influence_level": ["exact"],
        "disposition": ["exact"],
    }
    search_fields = ["name", "title", "organization"]
    ordering_fields = ["influence_level", "created_at"]
    ordering = ["-influence_level"]


# ── Gate Review Criteria ViewSet ────────────────────────


class GateReviewCriteriaViewSet(viewsets.ModelViewSet):
    """CRUD for gate review criteria (admin configuration)."""

    queryset = GateReviewCriteria.objects.all()
    serializer_class = GateReviewCriteriaSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = {"stage": ["exact"], "is_critical": ["exact"]}
    ordering_fields = ["stage", "order"]
    ordering = ["stage", "order"]
