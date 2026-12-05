"""Live multi-hazard intelligence: provider adapters, one threat model, geographic exposure and risk.

Flow: providers fetch external data -> engine normalises it into Threat records and removes
duplicates -> risk works out which synthetic facilities are exposed and what the documented
impact models predict -> the user approves a proposal -> the existing scenario, simulation,
agent and optimisation pipeline runs it.
"""
