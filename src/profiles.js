// Specialists. Each one is a named list of tools it may use, so a researcher cannot delete files
// and a checker cannot change anything. The approval gate still applies on top of this.

export const PROFILES = {
  general: { label: 'General', tools: '*' },
  researcher: {
    label: 'Researcher',
    tools: ['web_search', 'web_fetch', 'recall', 'note_search', 'note_add', 'file_read', 'file_list', 'file_write', 'calc', 'time_now', 'source_add', 'research_topics', 'research_brief', 'cite_sources', 'summarize_text', 'check_readability'],
  },
  builder: {
    label: 'Builder',
    tools: ['file_read', 'file_write', 'file_list', 'file_delete', 'run_code', 'calc', 'note_add', 'recall', 'time_now'],
  },
  planner: {
    label: 'Planner',
    tools: ['task_add', 'task_list', 'task_done', 'recall', 'remember', 'note_search', 'note_add', 'time_now', 'calc'],
  },
  engineer: {
    label: 'Engineer',
    tools: ['convert_units', 'list_units', 'tyre_size', 'vehicle_speed', 'gear_table', 'engine_power', 'engine_geometry', 'stopping_distance', 'wheel_force', 'ohms_law', 'fuel_cost', 'calc', 'critical_path', 'estimate_time', 'decision_matrix', 'note_add', 'note_search', 'recall', 'time_now'],
  },
  architect: {
    label: 'Architect',
    tools: ['capacity_estimate', 'availability_math', 'threat_model', 'adr_add', 'adr_list', 'decision_matrix', 'critical_path', 'estimate_time', 'project_scan', 'code_search', 'file_outline', 'fs_read', 'fs_list', 'note_add', 'recall', 'calc'],
  },
  coder: {
    label: 'Coder',
    tools: ['regex_test', 'json_check', 'text_diff', 'code_outline', 'find_todos', 'hash_text', 'encode_text', 'project_scan', 'code_search', 'file_outline', 'fs_read', 'fs_list', 'fs_write', 'fs_search', 'run_code', 'calc', 'note_add', 'recall'],
  },
  tutor: {
    label: 'Tutor',
    tools: ['card_add', 'card_review', 'card_grade', 'study_decks', 'summarize_text', 'check_readability', 'convert_units', 'calc', 'note_add', 'note_search', 'recall', 'time_now'],
  },
  life: {
    label: 'Life organiser',
    tools: ['life_brief', 'plan_day', 'plan_week', 'event_add', 'event_list', 'event_remove', 'task_plan_info', 'task_add', 'task_list', 'task_done', 'promise_add', 'promise_list', 'promise_done', 'habit_add', 'habit_check', 'habit_status', 'money_add', 'money_summary', 'money_recent', 'budget_set', 'debt_add', 'debt_pay', 'debt_list', 'extract_actions', 'write_from_template', 'date_math', 'convert_timezone', 'recall', 'remember', 'time_now'],
  },
  checker: {
    label: 'Checker',
    tools: ['recall', 'note_search', 'file_read', 'file_list', 'task_list', 'calc', 'time_now'],
  },
};

export function profileAllows(name, toolName) {
  const p = PROFILES[name];
  if (!p) return false;
  return p.tools === '*' || p.tools.includes(toolName);
}
