// Shapes returned by the TWINCARE API (only the fields the UI reads).

export type Health = {
  status: string; version: string; database: string; solver: string; simulation: string;
  agents: { orchestrator: string; llm: string; llm_model: string | null }; time: string;
};

export type Hospital = {
  id: string; name: string; facility_type: "primary" | "secondary" | "tertiary"; latitude: number; longitude: number;
  x_km: number; y_km: number; total_beds: number; effective_beds?: number; occupied_beds: number; available_beds: number;
  icu_capacity: number; icu_occupied: number; available_staff: number; staff_capacity: number; staff_limit?: number;
  emergency_capacity: number; intake_capacity?: number; inventory: Record<string, number>; inventory_par: Record<string, number>;
  inventory_ratio?: Record<string, number | null>; operational_status: string; occupancy_ratio?: number; shortage?: string[];
  overloaded?: boolean; depot_id: string; admissions_last_hour?: number; rejections_last_hour?: number; patients_per_staff: number;
};

export type Zone = {
  id: string; name: string; latitude: number; longitude: number; x_km: number; y_km: number; synthetic_population: number;
  demand_rate: number; current_demand_rate?: number; demand_multiplier?: number; vulnerability_score: number; access_priority: number;
  arrivals_last_hour?: number; unmet_last_hour?: number; served_last_hour?: number;
};

export type Ambulance = { id: string; base_zone: string; current_zone: string; destination: string | null; availability_status: string; capacity: number };

export type Depot = {
  id: string; name: string; latitude: number; longitude: number; x_km: number; y_km: number; inventory: Record<string, number>;
  storage_capacity: Record<string, number>; distribution_capacity: Record<string, number>; operational_status: string; capacity_factor?: number;
};

export type Connection = { id: string; source: string; target: string; kind: "road" | "supply" | "referral"; travel_minutes: number; distance_km: number; status?: string };

export type Alert = { severity: "critical" | "warning"; entity: string | null; kind: string; message: string };

export type Summary = {
  hospitals: number; zones: number; ambulances: number; depots: number; total_beds: number; available_beds: number; occupied_beds: number;
  active_ambulances: number; available_ambulances: number; hospital_inventory: Record<string, number>; depot_inventory: Record<string, number>;
  demand_rate: number; overloaded_hospitals: string[]; short_hospitals: string[]; closed_links: number; network_status: string;
};

export type NetworkView = {
  name: string; seed: number; hospitals: Hospital[]; zones: Zone[]; ambulances: Ambulance[]; depots: Depot[]; connections: Connection[];
  assumptions: string[]; network_status: string; hour: number; waiting: number; summary: Summary; alerts: Alert[];
  view: { mode: "initial" | "simulation"; simulation_id: string | null; scenario_id?: string; scenario_name?: string; strategy?: string; hour: number; duration?: number; status?: string };
};

export type SeriesRow = {
  t: number; status: string; waiting: number; arrivals: number; unmet: number; served: number; occupied: number; beds: number;
  overloaded: number; short: number; busy_ambulances: number; fleet?: number; hospital_occ: Record<string, number>; zone_arrivals: Record<string, number>;
};

export type Metrics = Record<string, number | null | boolean | Record<string, number> | undefined> & {
  unmet_demand: number; unmet_fraction: number; avg_wait_hours: number; overload_hours: number; shortage_hours: number;
  recovery_hours: number | null; recovery_censored: boolean; resource_utilisation: number; access_disparity: number; vulnerable_gap: number;
  transport_minutes: number; demand_total: number; admitted: number; demand_censored: number; redirects: number; cascade_max_depth: number;
};

export type Simulation = {
  id: string; scenario_id: string; scenario_name: string; strategy: string; random_seed: number; duration: number; status: string;
  started_at: string; completed_at: string | null; label: string; metrics?: Metrics; error?: string; interventions?: Record<string, unknown>;
  zone_metrics?: Record<string, { resolved: number; unmet: number; unmet_fraction: number; avg_wait_hours: number | null; vulnerability: number }>;
  hospital_metrics?: Record<string, { overload_hours: number; shortage_hours: number; peak_occupancy: number; admissions: number; critical_hours: number }>;
  progress?: { progress?: number; latest?: { t: number; network_status: string } } | null;
  agent_analysis?: { decision_ids: string[]; orchestrator: string; completed_at: string };
  event_count?: number; propagation_count?: number;
};

export type Overview = {
  summary: Summary; alerts: Alert[]; view: NetworkView["view"]; series: { duration: number; rows: SeriesRow[] } | null;
  active_simulation: (Pick<Simulation, "id" | "scenario_name" | "strategy" | "status" | "completed_at" | "metrics" | "duration" | "random_seed">) | null;
  running_simulations: { id: string; scenario_name: string; strategy: string; started_at: string }[];
  latest_exercise: ExerciseBrief | null;
  counts: Record<string, number>; latest_report: { id: string; title: string; generated_at: string } | null;
  hospitals: Pick<Hospital, "id" | "name" | "facility_type" | "total_beds" | "effective_beds" | "occupied_beds" | "available_beds" | "occupancy_ratio" | "operational_status">[];
  zones: Pick<Zone, "id" | "name" | "demand_rate" | "current_demand_rate" | "demand_multiplier" | "vulnerability_score" | "arrivals_last_hour" | "unmet_last_hour">[];
};

export type DisruptionEvent = {
  type: string; targets: string[]; severity: number; demand_multiplier: number | null; start_hour: number; duration_hours: number;
};

export type Scenario = {
  id: string; name: string; description: string; category: string; disruption_events: DisruptionEvent[]; simulation_duration: number;
  random_seed: number; status: string; origin: string; validation: { valid: boolean; errors: string[]; warnings: string[] } | null;
  created_at: string; updated_at: string; last_simulation_id: string | null; red_team_rationale?: RedTeamRationale | null;
  simulations?: { id: string; strategy: string; status: string; random_seed: number; completed_at: string | null; label: string }[];
};

export type RedTeamRationale = {
  vulnerabilities: string[]; bounds: Record<string, number>; search_hours: number; seed: number; control: { unmet_fraction: number; score: number };
  candidates: { key: string; label: string; score: number; unmet_fraction: number; overload_hours: number; shortage_hours: number; access_disparity: number; cascade_max_depth: number }[];
  chosen: string; isolated_components: { type: string; targets: string[]; unmet_fraction: number; score: number }[]; compound_excess_unmet: number; interpretation: string;
};

export type Template = { key: string; name: string; category: string; description: string; disruption_events: DisruptionEvent[] };
export type DisruptionType = { type: string; label: string; effect: string; uses: string[]; targets: string };

export type EventRec = { t: number; type: string; entity: string | null; detail: string; data?: Record<string, unknown> };
export type Propagation = { t: number; from: string; to: string; mechanism: string; detail: string; depth: number };

export type Stats = { n: number; n_missing: number; mean: number | null; median: number | null; std: number | null; min: number | null; max: number | null; ci95: [number, number] | null };
export type Paired = Stats & { test: string | null; p_value: number | null; note: string | null };

export type Condition = { key: string; label: string; strategy: string; interventions: Record<string, unknown> | null; weights: Record<string, number> };

export type Experiment = {
  id: string; name: string; scenario_id: string; scenario_name: string; selected_strategies: string[]; conditions: Condition[]; trial_count: number;
  random_seeds: number[]; simulation_duration: number; weights: Record<string, number>; hypotheses: string[]; status: string; created_at: string;
  completed_at?: string; error?: string; progress?: { done: number; total: number }; live?: { progress?: number; stage?: string } | null;
  trials: { trial: number; seed: number; condition: string; strategy: string; metrics: Record<string, number | null | boolean> }[];
  results: null | {
    metric_definitions: Record<string, { label: string; unit: string; better: string; definition: string }>;
    statistics: Record<string, Record<string, Stats>>; paired_vs_baseline: Record<string, Record<string, Paired>>;
    zone_unmet_fraction: Record<string, Record<string, number>>; timeseries: Record<string, Record<string, number[]>>;
    recovery_censored_trials: Record<string, number>; versions: Record<string, string>; notes: string[];
  };
};

export type OptResult = {
  strategy: string; status: string; solver: string; objective: number | null; weights: Record<string, number> | null;
  summary: { total_demand?: number; unmet_demand?: number; unmet_fraction?: number; weighted_unmet?: number; avg_travel_minutes?: number | null; transport_minutes_total?: number;
    facility_utilisation?: Record<string, number | null>; mean_utilisation?: number; resource_cost?: number; access_disparity?: number; vulnerable_gap?: number; zone_unmet_fraction?: Record<string, number> };
  constraints: { constraint: string; satisfied: boolean; max_violation?: number; detail?: string }[]; constraints_ok: boolean;
  allocation: { zone: string; hospital: string; group: string; units: number; travel_minutes: number }[];
};

export type OptRun = {
  id: string; created_at: string; source: string; simulation_id: string | null; snapshot_hour: number; horizon_hours: number; require_full_coverage: boolean;
  problem: { demand: Record<string, Record<string, number>>; capacity: Record<string, number>; critical_capacity: Record<string, number>; ambulance_hours: number; unreachable_pairs: number };
  formulation: string; results: OptResult[];
};

export type ExerciseBrief = {
  id: string; scenario_id: string; scenario_name: string; status: string; started_at: string; completed_at?: string | null;
  problems: number; critical: number; fixes: number; solved: number; reduced: number;
};

export type Problem = {
  id: string; kind: string; entity: string | null; entity_name: string | null; area: string; severity: "critical" | "serious" | "warning";
  title: string; evidence: string; before: number; after?: number; outcome?: "solved" | "reduced" | "unchanged" | "worse" | "external";
};

export type Fix = { id: string; key: string; area: string; title: string; detail: string; limit: string; addresses: string[]; within_limits: boolean };

export type Exercise = {
  id: string; scenario_id: string; scenario_name: string; status: string; stage: string; started_at: string; completed_at?: string; error?: string;
  steps: { t: string; step: string; detail: string }[]; attack_simulation_id?: string; defended_simulation_id?: string;
  problems?: Problem[]; fixes?: Fix[]; chosen_fixes?: string[];
  comparison?: { metric: string; attack: number | null; defended: number | null; difference: number | null }[]; comparison_note?: string;
  scenario?: Scenario; attack?: Simulation; defended?: Simulation;
  attack_series?: { duration: number; rows: SeriesRow[] } | null; defended_series?: { duration: number; rows: SeriesRow[] } | null;
  progress?: { stage?: string; detail?: string } | null;
};

export type ReportSection = { key: string; title: string; text?: string | null; data?: unknown; findings?: { text: string; condition?: string; metric?: string; p_value?: number | null }[] };
export type Report = { id: string; kind: "experiment" | "arena"; source_id: string; title: string; scenario_id: string; generated_at: string; sections: ReportSection[] };

export type Agent = { id: string; name: string; role: string; reads: string[] };
export type Decision = { id: string; agent_id: string; simulation_id: string; scenario_id: string; timestamp: string; explanation: string; proposed_action: Record<string, unknown> | null;
  constraints: string[]; confidence: number | null; execution_status: string; reasoning_source: string; model_version: string; input_references: string[] };
