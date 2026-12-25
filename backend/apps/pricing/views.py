import logging
from decimal import Decimal

from django.utils import timezone
from rest_framework import viewsets, permissions, filters, status
from rest_framework.decorators import api_view, permission_classes as perm_decorator
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend

from apps.pricing.models import (
    ConsultantProfile,
    CostModel,
    LOEEstimate,
    PricingApproval,
    PricingScenario,
    PricingVolume,
    RateCard,
)
from apps.pricing.serializers import (
    ConsultantProfileSerializer,
    CostModelSerializer,
    LOEEstimateSerializer,
    PricingApprovalSerializer,
    PricingScenarioSerializer,
    PricingVolumeSerializer,
    RateCardSerializer,
)

logger = logging.getLogger(__name__)


class RateCardViewSet(viewsets.ModelViewSet):
    """CRUD for labor-category rate cards."""
    queryset = RateCard.objects.all()
    serializer_class = RateCardSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ["is_active", "clearance_required"]
    search_fields = ["labor_category", "gsa_equivalent", "gsa_sin"]
    ordering_fields = ["labor_category", "internal_rate", "created_at"]


class ConsultantProfileViewSet(viewsets.ModelViewSet):
    """CRUD for consultant profiles used in staffing plans."""
    queryset = ConsultantProfile.objects.select_related("labor_category").all()
    serializer_class = ConsultantProfileSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ["is_available", "is_key_personnel", "clearance_level"]
    search_fields = ["name", "bio", "skills"]
    ordering_fields = ["name", "hourly_cost", "years_experience", "created_at"]


class LOEEstimateViewSet(viewsets.ModelViewSet):
    """List and detail views for Level of Effort estimates."""
    queryset = LOEEstimate.objects.select_related("deal").all()
    serializer_class = LOEEstimateSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["deal", "estimation_method"]
    ordering_fields = ["version", "total_hours", "created_at"]


class CostModelViewSet(viewsets.ModelViewSet):
    """List and detail views for cost models."""
    queryset = CostModel.objects.select_related("deal", "loe").all()
    serializer_class = CostModelSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["deal"]
    ordering_fields = ["version", "total_cost", "created_at"]


class PricingScenarioViewSet(viewsets.ModelViewSet):
    """CRUD for pricing scenarios with expected-value analysis."""
    queryset = PricingScenario.objects.select_related("deal", "cost_model").all()
    serializer_class = PricingScenarioSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ["deal", "strategy_type", "is_recommended"]
    search_fields = ["name", "rationale"]
    ordering_fields = ["expected_value", "margin_pct", "total_price", "created_at"]


class PricingApprovalViewSet(viewsets.ModelViewSet):
    """CRUD for pricing approval HITL gates."""
    queryset = PricingApproval.objects.select_related(
        "deal", "scenario", "requested_by", "approved_by"
    ).all()
    serializer_class = PricingApprovalSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["deal", "status"]
    ordering_fields = ["status", "created_at"]

    def perform_create(self, serializer):
        serializer.save(requested_by=self.request.user)

    def perform_update(self, serializer):
        instance = self.get_object()
        new_status = serializer.validated_data.get("status", instance.status)
        extra = {}
        if new_status in ("approved", "rejected") and instance.status == "pending":
            extra["approved_by"] = self.request.user
            extra["decided_at"] = timezone.now()
        serializer.save(**extra)


class PricingVolumeViewSet(viewsets.ModelViewSet):
    """CRUD for pricing volumes linked to proposals."""
    queryset = PricingVolume.objects.select_related(
        "deal", "proposal", "selected_scenario", "approved_by"
    ).all()
    serializer_class = PricingVolumeSerializer
    permission_classes = [permissions.IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["deal", "proposal", "status"]
    ordering_fields = ["total_price", "status", "created_at"]


@api_view(["POST"])
@perm_decorator([permissions.IsAuthenticated])
def build_pricing_for_deal(request):
    """Build LOE, CostModel, and PricingScenarios for a deal.

    Called by the Pricing Agent to create deal-specific pricing data
    derived from the TechnicalSolution and RateCards. If pricing already
    exists, it deletes old data and rebuilds from the latest solution.

    POST body: {"deal_id": "<uuid>", "force": true|false}
    """
    from apps.deals.models import Deal
    from apps.proposals.models import TechnicalSolution

    deal_id = request.data.get("deal_id")
    force = request.data.get("force", False)
    if not deal_id:
        return Response({"error": "deal_id is required"}, status=status.HTTP_400_BAD_REQUEST)

    try:
        deal = Deal.objects.select_related("opportunity").get(pk=deal_id)
    except Deal.DoesNotExist:
        return Response({"error": f"Deal {deal_id} not found"}, status=status.HTTP_404_NOT_FOUND)

    if not force and deal.pricing_scenarios.exists():
        cm = CostModel.objects.filter(deal=deal).order_by("-version").first()
        scenarios = PricingScenario.objects.filter(deal=deal)
        loe = LOEEstimate.objects.filter(deal=deal).first()
        return Response({
            "status": "already_exists",
            "cost_model_id": str(cm.id) if cm else None,
            "loe_id": str(loe.id) if loe else None,
            "scenarios_count": scenarios.count(),
            "total_cost": str(cm.total_cost) if cm else "0",
            "total_hours": loe.total_hours if loe else 0,
        })

    if force:
        PricingScenario.objects.filter(deal=deal).delete()
        CostModel.objects.filter(deal=deal).delete()
        LOEEstimate.objects.filter(deal=deal).delete()

    solution = TechnicalSolution.objects.filter(deal=deal).first()

    # Build WBS from solution components
    wbs_elements = []
    total_hours = 0

    if solution and solution.core_components:
        components = solution.core_components
        if isinstance(components, list):
            for i, comp in enumerate(components):
                comp_name = comp if isinstance(comp, str) else comp.get("name", f"Component {i+1}")
                hours = 320
                wbs_elements.append({
                    "wbs_id": f"1.{i+1}",
                    "name": comp_name,
                    "labor_category": "Software Engineer",
                    "hours_optimistic": int(hours * 0.7),
                    "hours_likely": hours,
                    "hours_pessimistic": int(hours * 1.5),
                    "hours_estimated": hours,
                })
                total_hours += hours

    # Standard GovCon overhead tasks
    standard_tasks = [
        ("Project Management", "Program Manager", 240),
        ("Quality Assurance", "QA Analyst", 160),
        ("Security & Compliance", "Security Engineer", 120),
        ("Documentation & Training", "Technical Writer", 80),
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

    if not wbs_elements:
        wbs_elements = [
            {"wbs_id": "1.1", "name": "Technical Implementation",
             "labor_category": "Software Engineer", "hours_estimated": 1000},
            {"wbs_id": "1.2", "name": "Project Management",
             "labor_category": "Program Manager", "hours_estimated": 240},
        ]
        total_hours = 1240

    loe = LOEEstimate.objects.create(
        deal=deal,
        wbs_elements=wbs_elements,
        total_hours=total_hours,
        total_ftes=round(total_hours / 2080, 1),
        duration_months=12,
        estimation_method="wbs_bottom_up" if solution else "analogous",
        confidence_level=0.7 if solution else 0.5,
    )

    # Build cost model from LOE + rate cards
    labor_detail = []
    direct_labor = Decimal("0")

    for elem in wbs_elements:
        category = elem.get("labor_category", "Software Engineer")
        hours = elem.get("hours_estimated", 0)
        rate_card = RateCard.objects.filter(
            labor_category__icontains=category, is_active=True
        ).first()
        rate = rate_card.internal_rate if rate_card else Decimal("125.00")
        line_total = rate * hours
        direct_labor += line_total
        labor_detail.append({
            "category": category,
            "hours": hours,
            "rate": str(rate),
            "total": str(line_total),
        })

    fringe_rate, overhead_rate, ga_rate = 0.30, 0.40, 0.10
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

    # Generate pricing scenarios using the scenario engine
    from apps.pricing.services.scenario_engine import generate_scenarios, run_sensitivity_analysis
    scenarios = generate_scenarios(str(cost_model.id))

    # Run sensitivity analysis on the recommended scenario
    recommended = next((s for s in scenarios if s.is_recommended), None)
    sensitivity = {}
    if recommended:
        try:
            sensitivity = run_sensitivity_analysis(str(recommended.id), iterations=500)
        except Exception as exc:
            logger.warning("Sensitivity analysis failed: %s", exc)

    scenario_data = PricingScenarioSerializer(scenarios, many=True).data

    logger.info(
        "build_pricing_for_deal: deal=%s hours=%d cost=$%s scenarios=%d",
        deal_id, total_hours, total_cost, len(scenarios),
    )

    return Response({
        "status": "created",
        "deal_id": str(deal.id),
        "loe_id": str(loe.id),
        "cost_model_id": str(cost_model.id),
        "total_hours": total_hours,
        "total_cost": str(total_cost),
        "direct_labor": str(direct_labor),
        "fringe_benefits": str(fringe),
        "overhead": str(overhead),
        "ga_expense": str(ga),
        "labor_detail": labor_detail,
        "scenarios_count": len(scenarios),
        "scenarios": scenario_data,
        "sensitivity": sensitivity,
        "has_solution": solution is not None,
        "components_count": len(solution.core_components) if solution and solution.core_components else 0,
    }, status=status.HTTP_201_CREATED)
