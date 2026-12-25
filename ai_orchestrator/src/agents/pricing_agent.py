"""Pricing AI Agent using LangGraph.

Builds deal-specific cost models and pricing scenarios by calling the Django
backend's build-pricing endpoint, then uses the LLM for price-to-win analysis
and negotiation guidance based on real numbers.
"""
import json
import logging
import os
from typing import Annotated, Any
import operator

import httpx
from src.llm_provider import get_chat_model
from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, StateGraph
from typing_extensions import TypedDict

from src.agents.base import BaseAgent

logger = logging.getLogger("ai_orchestrator.agents.pricing")

DJANGO_API_URL = os.getenv("DJANGO_API_URL", "http://django-api:8001")
DJANGO_SERVICE_TOKEN = os.getenv("DJANGO_SERVICE_TOKEN", "")


# ── State ─────────────────────────────────────────────────────────────────────

class PricingState(TypedDict):
    deal_id: str
    deal: dict
    cost_model: dict
    scenarios: list[dict]
    labor_detail: list[dict]
    pricing_build_result: dict
    market_intelligence: list
    price_to_win_estimate: dict
    recommended_scenario: dict
    pricing_strategy: str
    risk_factors: list[str]
    negotiation_guidance: str
    messages: Annotated[list, operator.add]


# ── Django API helpers ────────────────────────────────────────────────────────

def _auth_headers() -> dict[str, str]:
    token = DJANGO_SERVICE_TOKEN
    return {"Authorization": f"Bearer {token}"} if token else {}


async def _fetch_deal(deal_id: str) -> dict:
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{DJANGO_API_URL}/api/deals/{deal_id}/",
                headers=_auth_headers(),
            )
            resp.raise_for_status()
            return resp.json()
    except Exception as exc:
        logger.warning("Could not fetch deal %s: %s", deal_id, exc)
        return {"id": deal_id, "title": "Unknown Deal"}


async def _build_pricing(deal_id: str, force: bool = False) -> dict:
    """Call Django backend to build LOE, CostModel, and PricingScenarios."""
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(
                f"{DJANGO_API_URL}/api/pricing/build-pricing/",
                json={"deal_id": deal_id, "force": force},
                headers=_auth_headers(),
            )
            resp.raise_for_status()
            return resp.json()
    except Exception as exc:
        logger.error("build-pricing API call failed for deal %s: %s", deal_id, exc)
        return {"error": str(exc)}


async def _fetch_market_intelligence() -> list:
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{DJANGO_API_URL}/api/pricing/pricing-intelligence/?ordering=-data_date&limit=20",
                headers=_auth_headers(),
            )
            resp.raise_for_status()
            return resp.json().get("results", [])
    except Exception as exc:
        logger.warning("Could not fetch market intelligence: %s", exc)
        return []


async def _update_scenario_rationale(scenario_id: str, rationale: str) -> None:
    """Update a scenario's rationale field via the Django API."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            await client.patch(
                f"{DJANGO_API_URL}/api/pricing/scenarios/{scenario_id}/",
                json={"rationale": rationale},
                headers=_auth_headers(),
            )
    except Exception as exc:
        logger.warning("Could not update scenario %s rationale: %s", scenario_id, exc)


# ── LLM ───────────────────────────────────────────────────────────────────────

def _get_llm():
    return get_chat_model(max_tokens=2048)


# ── Graph nodes ───────────────────────────────────────────────────────────────

async def load_and_build_pricing(state: PricingState) -> dict:
    """Fetch deal data and build pricing via Django backend."""
    logger.info("Loading context and building pricing for deal %s", state["deal_id"])

    deal = await _fetch_deal(state["deal_id"])

    # Call the backend to build LOE + CostModel + Scenarios
    build_result = await _build_pricing(state["deal_id"], force=True)

    if build_result.get("error"):
        logger.error("Build pricing failed: %s", build_result["error"])
        return {
            "deal": deal,
            "pricing_build_result": build_result,
            "scenarios": [],
            "labor_detail": [],
            "cost_model": {},
            "messages": [HumanMessage(content=f"Pricing build failed: {build_result['error']}")],
        }

    market_intelligence = await _fetch_market_intelligence()

    scenarios = build_result.get("scenarios", [])
    labor_detail = build_result.get("labor_detail", [])

    cost_model = {
        "total_cost": build_result.get("total_cost", "0"),
        "direct_labor": build_result.get("direct_labor", "0"),
        "fringe_benefits": build_result.get("fringe_benefits", "0"),
        "overhead": build_result.get("overhead", "0"),
        "ga_expense": build_result.get("ga_expense", "0"),
        "total_hours": build_result.get("total_hours", 0),
        "components_count": build_result.get("components_count", 0),
        "has_solution": build_result.get("has_solution", False),
    }

    msg = (
        f"Pricing built for deal '{deal.get('title', '')}': "
        f"${build_result.get('total_cost', '0')} total cost, "
        f"{build_result.get('scenarios_count', 0)} scenarios, "
        f"{build_result.get('total_hours', 0)} labor hours"
    )

    return {
        "deal": deal,
        "pricing_build_result": build_result,
        "scenarios": scenarios,
        "labor_detail": labor_detail,
        "cost_model": cost_model,
        "market_intelligence": market_intelligence,
        "messages": [HumanMessage(content=msg)],
    }


async def analyze_price_to_win(state: PricingState) -> dict:
    """LLM analyzes the real pricing data and recommends optimal strategy."""
    logger.info("Analyzing price-to-win for deal %s", state["deal_id"])

    if not state["scenarios"]:
        return {
            "price_to_win_estimate": {"analysis": "No scenarios generated.", "win_probability": 0},
            "messages": [HumanMessage(content="No scenarios to analyze.")],
        }

    llm = _get_llm()

    # Build a concise summary of the real scenarios for the LLM
    scenario_summary = []
    for s in state["scenarios"]:
        scenario_summary.append(
            f"- {s.get('name', s.get('strategy_type', 'Unknown'))}: "
            f"Price=${s.get('total_price', 0)}, "
            f"Margin={s.get('margin_pct', 0):.1%}, "
            f"P(win)={s.get('probability_of_win', 0):.1%}, "
            f"EV=${s.get('expected_value', 0)}, "
            f"Position={s.get('competitive_position', 'Unknown')}"
        )

    system = SystemMessage(
        content=(
            "You are a pricing analyst specializing in U.S. government contracting. "
            "Analyze the REAL pricing scenarios generated for this deal and provide "
            "strategic guidance. Base your analysis on the actual numbers provided."
        )
    )
    human = HumanMessage(
        content=(
            f"Deal: {state['deal'].get('title', 'Unknown')}\n"
            f"Estimated Value: ${state['deal'].get('estimated_value', 'Unknown')}\n\n"
            f"Cost Model:\n"
            f"  Total Cost: ${state['cost_model'].get('total_cost', '0')}\n"
            f"  Direct Labor: ${state['cost_model'].get('direct_labor', '0')}\n"
            f"  Total Hours: {state['cost_model'].get('total_hours', 0)}\n"
            f"  Components: {state['cost_model'].get('components_count', 0)}\n\n"
            f"Pricing Scenarios:\n" + "\n".join(scenario_summary) + "\n\n"
            f"Market Intelligence Records: {len(state['market_intelligence'])}\n\n"
            "Provide:\n"
            "1. Which scenario strategy you recommend and why\n"
            "2. Key pricing risks specific to this deal\n"
            "3. Win probability assessment\n"
            "4. Brief negotiation guidance\n"
        )
    )

    try:
        response = await llm.ainvoke([system, human])
        content = response.content
    except Exception as exc:
        logger.error("LLM failed in analyze_price_to_win: %s", exc)
        content = "Price-to-win analysis unavailable due to LLM error."

    # Find the recommended scenario from the real data
    recommended = next(
        (s for s in state["scenarios"] if s.get("is_recommended")),
        state["scenarios"][0] if state["scenarios"] else {},
    )
    win_prob = recommended.get("probability_of_win", 0.5)

    # Extract risk factors from LLM response
    risk_factors = [
        line.strip("- •").strip()
        for line in content.split("\n")
        if line.strip().startswith(("-", "•")) and "risk" in line.lower()
    ]

    return {
        "price_to_win_estimate": {
            "analysis": content,
            "win_probability": win_prob,
            "recommended_scenario_id": recommended.get("id"),
            "recommended_strategy": recommended.get("strategy_type", "competitive"),
            "recommended_price": str(recommended.get("total_price", 0)),
        },
        "recommended_scenario": recommended,
        "pricing_strategy": recommended.get("name", "Competitive Pricing"),
        "risk_factors": risk_factors or ["Market competition", "Cost escalation", "Schedule risk"],
        "negotiation_guidance": content,
        "messages": [HumanMessage(content=f"PTW analysis complete. Recommended: {recommended.get('name', 'N/A')}")],
    }


async def persist_analysis(state: PricingState) -> dict:
    """Update the recommended scenario with the LLM's analysis as rationale."""
    logger.info("Persisting analysis for deal %s", state["deal_id"])

    scenario_id = state.get("price_to_win_estimate", {}).get("recommended_scenario_id")
    analysis = state.get("price_to_win_estimate", {}).get("analysis", "")

    if scenario_id and analysis:
        await _update_scenario_rationale(scenario_id, analysis[:2000])

    return {
        "messages": [HumanMessage(content="Analysis persisted to recommended scenario.")],
    }


# ── Graph builder ─────────────────────────────────────────────────────────────

def build_pricing_graph() -> StateGraph:
    """Construct and compile the pricing LangGraph workflow."""
    workflow = StateGraph(PricingState)

    workflow.add_node("load_and_build_pricing", load_and_build_pricing)
    workflow.add_node("analyze_price_to_win", analyze_price_to_win)
    workflow.add_node("persist_analysis", persist_analysis)

    workflow.set_entry_point("load_and_build_pricing")
    workflow.add_edge("load_and_build_pricing", "analyze_price_to_win")
    workflow.add_edge("analyze_price_to_win", "persist_analysis")
    workflow.add_edge("persist_analysis", END)

    return workflow.compile()


pricing_graph = build_pricing_graph()


# ── Agent class ───────────────────────────────────────────────────────────────

class PricingAgent(BaseAgent):
    """LangGraph-based Pricing AI Agent.

    Builds deal-specific cost models and pricing scenarios from the
    TechnicalSolution and RateCards, then uses LLM for strategic analysis.
    """

    agent_name = "pricing_agent"

    async def run(self, input_data: dict[str, Any]) -> dict[str, Any]:
        deal_id = input_data.get("deal_id", "")
        if not deal_id:
            return {"error": "deal_id is required"}

        initial_state: PricingState = {
            "deal_id": deal_id,
            "deal": {},
            "cost_model": {},
            "scenarios": [],
            "labor_detail": [],
            "pricing_build_result": {},
            "market_intelligence": [],
            "price_to_win_estimate": {},
            "recommended_scenario": {},
            "pricing_strategy": "",
            "risk_factors": [],
            "negotiation_guidance": "",
            "messages": [],
        }

        try:
            await self.emit_event(
                "thinking",
                {"message": f"Building pricing model for deal {deal_id}"},
                execution_id=deal_id,
            )
            final_state = await pricing_graph.ainvoke(initial_state)

            build = final_state["pricing_build_result"]
            await self.emit_event(
                "output",
                {
                    "strategy": final_state["pricing_strategy"],
                    "total_cost": build.get("total_cost", "0"),
                    "scenarios_count": build.get("scenarios_count", 0),
                },
                execution_id=deal_id,
            )
            return {
                "deal_id": final_state["deal_id"],
                "total_cost": build.get("total_cost", "0"),
                "total_hours": build.get("total_hours", 0),
                "scenarios_count": build.get("scenarios_count", 0),
                "cost_model_id": build.get("cost_model_id"),
                "loe_id": build.get("loe_id"),
                "price_to_win_estimate": final_state["price_to_win_estimate"],
                "scenarios": final_state["scenarios"],
                "recommended_scenario": final_state["recommended_scenario"],
                "pricing_strategy": final_state["pricing_strategy"],
                "risk_factors": final_state["risk_factors"],
                "negotiation_guidance": final_state["negotiation_guidance"],
            }
        except Exception as exc:
            logger.exception("PricingAgent.run failed for deal %s", deal_id)
            await self.emit_event("error", {"error": str(exc)}, execution_id=deal_id)
            return {"error": str(exc), "deal_id": deal_id}
