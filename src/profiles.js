// Specialists. Each one is a named list of tools it may use, so a researcher cannot delete files
// and a checker cannot change anything. The approval gate still applies on top of this.

export const PROFILES = {
  general: { label: 'General', tools: '*' },
  researcher: {
    label: 'Researcher',
    tools: ['web_search', 'web_fetch', 'recall', 'note_search', 'note_add', 'file_read', 'file_list', 'file_write', 'calc', 'time_now'],
  },
  builder: {
    label: 'Builder',
    tools: ['file_read', 'file_write', 'file_list', 'file_delete', 'run_code', 'calc', 'note_add', 'recall', 'time_now'],
  },
  planner: {
    label: 'Planner',
    tools: ['task_add', 'task_list', 'task_done', 'recall', 'remember', 'note_search', 'note_add', 'time_now', 'calc'],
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
