import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  MessageSquarePlus,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import type { TaskPriority, TaskRecord, TaskStatus } from '../../types/index.ts';
import { formatDateNY, formatDateTimeNY } from '../../utils/dates.ts';
import { ConfirmDialog } from '../layout/ConfirmDialog.tsx';
import { Modal } from '../layout/Modal.tsx';

const STATUS_OPTIONS: TaskStatus[] = [
  'Not started',
  'In progress',
  'Waiting',
  'Blocked',
  'On-Hold',
  'Done',
  'N/A',
];
const PRIORITY_OPTIONS: TaskPriority[] = ['Urgent', 'High', 'Medium', 'Low'];

const PRIORITY_BADGE: Record<string, string> = {
  Urgent: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800',
  High: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800',
  Medium: 'bg-sky-100 text-sky-800 border-sky-300 dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800',
  Low: 'bg-[#edeae2] text-[#4a463f] border-[#dcd8ce] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

export const ClientTasksView: React.FC = () => {
  const { clientState, updateClientState, currentUser, activeClient, pushToast } = useApp();
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'Regular' | 'Done' | 'All'>('Regular');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [editingTask, setEditingTask] = useState<TaskRecord | null>(null);
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskRecord | null>(null);
  const [isNewTask, setIsNewTask] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [showWorkSchedule, setShowWorkSchedule] = useState(false);
  const [showRunningNotes, setShowRunningNotes] = useState(false);

  const tasks = clientState?.tasks || [];

  const categories = useMemo(() => {
    const set = new Set<string>();
    tasks.forEach((t) => set.add(t.category || 'Uncategorized'));
    return Array.from(set).sort();
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (viewMode === 'Regular' && t.status === 'Done') return false;
      if (viewMode === 'Done' && t.status !== 'Done') return false;
      if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) return false;
      if (categoryFilter !== 'ALL' && (t.category || 'Uncategorized') !== categoryFilter) return false;
      if (q) {
        const hay = `${t.title} ${t.category} ${t.owner} ${t.notes} ${t.next} ${t.tag || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [categoryFilter, priorityFilter, search, statusFilter, tasks, viewMode]);

  const grouped = useMemo(() => {
    const map = new Map<string, TaskRecord[]>();
    for (const t of filteredTasks) {
      const cat = t.category || 'Uncategorized';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(t);
    }
    return Array.from(map.entries());
  }, [filteredTasks]);

  const summary = useMemo(() => {
    const total = tasks.length;
    const done = tasks.filter((t) => t.status === 'Done').length;
    const urgent = tasks.filter((t) => t.priority === 'Urgent' && t.status !== 'Done').length;
    const avgPct = total > 0 ? Math.round(tasks.reduce((s, t) => s + Number(t.percent || 0), 0) / total) : 0;
    return { total, done, open: total - done, urgent, avgPct };
  }, [tasks]);

  const openNewTask = () => {
    setIsNewTask(true);
    setEditingTask({
      id: crypto.randomUUID(),
      title: '',
      category: categories[0] || 'Priority to-do list',
      owner: activeClient === 'patrick' ? 'Patrick + Deric' : 'Derick',
      status: 'Not started',
      priority: 'Medium',
      due: '',
      percent: 0,
      next: '',
      notes: '',
      comments: [],
      todoItems: [],
      createdAt: new Date().toISOString(),
    });
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask || !editingTask.title.trim()) return;
    const nowIso = new Date().toISOString();
    const savedTask: TaskRecord = {
      ...editingTask,
      updatedAt: nowIso,
      completedAt: editingTask.status === 'Done' ? editingTask.completedAt || nowIso : '',
      percent: editingTask.status === 'Done' ? 100 : Number(editingTask.percent || 0),
    };

    await updateClientState((prev) => {
      const exists = prev.tasks.some((t) => t.id === savedTask.id);
      const nextTasks = exists
        ? prev.tasks.map((t) => (t.id === savedTask.id ? savedTask : t))
        : [savedTask, ...prev.tasks];
      const histEntry = {
        id: crypto.randomUUID(),
        itemType: 'task',
        taskId: savedTask.id,
        taskTitle: savedTask.title,
        status: savedTask.status,
        percent: savedTask.percent,
        summary: exists ? `Updated task "${savedTask.title}" (${savedTask.status})` : `Created task "${savedTask.title}"`,
        userName: currentUser,
        userEmail: currentUser,
        createdAt: nowIso,
      };
      return {
        ...prev,
        tasks: nextTasks,
        history: [histEntry, ...(prev.history || [])].slice(0, 500),
      };
    });

    pushToast({ tone: 'success', title: isNewTask ? 'Task added' : 'Task saved', detail: savedTask.title });
    setEditingTask(null);
    setIsNewTask(false);
  };

  const handleDeleteTask = async (task: TaskRecord) => {
    const nowIso = new Date().toISOString();
    await updateClientState((prev) => ({
      ...prev,
      tasks: prev.tasks.filter((t) => t.id !== task.id),
      history: [
        {
          id: crypto.randomUUID(),
          itemType: 'task',
          taskId: task.id,
          taskTitle: task.title,
          summary: `Deleted task "${task.title}"`,
          userName: currentUser,
          userEmail: currentUser,
          createdAt: nowIso,
        },
        ...(prev.history || []),
      ].slice(0, 500),
    }));
    setPendingDeleteTask(null);
    setEditingTask(null);
    pushToast({ tone: 'info', title: 'Task deleted', detail: task.title });
  };

  const handleAddComment = async () => {
    if (!editingTask || !commentText.trim()) return;
    const nowIso = new Date().toISOString();
    const nextComment = {
      id: crypto.randomUUID(),
      author: currentUser,
      authorEmail: currentUser,
      text: commentText.trim(),
      createdAt: nowIso,
    };
    const updatedTask: TaskRecord = {
      ...editingTask,
      comments: [nextComment, ...(editingTask.comments || [])],
      updatedAt: nowIso,
    };
    setEditingTask(updatedTask);
    setCommentText('');
    await updateClientState((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === updatedTask.id ? updatedTask : t)),
      history: [
        {
          id: crypto.randomUUID(),
          itemType: 'comment',
          taskId: updatedTask.id,
          taskTitle: updatedTask.title,
          summary: `Commented on "${updatedTask.title}": ${nextComment.text.slice(0, 60)}`,
          userName: currentUser,
          userEmail: currentUser,
          createdAt: nowIso,
        },
        ...(prev.history || []),
      ].slice(0, 500),
    }));
  };

  const toggleTodoItem = async (task: TaskRecord, todoId: string) => {
    const nowIso = new Date().toISOString();
    const nextTodos = (task.todoItems || []).map((td) =>
      td.id === todoId
        ? {
            ...td,
            status: td.status === 'Done' ? 'Open' : 'Done',
            closedAt: td.status === 'Done' ? '' : nowIso,
            updatedAt: nowIso,
          }
        : td
    );
    const updatedTask = { ...task, todoItems: nextTodos, updatedAt: nowIso };
    await updateClientState((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === task.id ? updatedTask : t)),
    }));
  };

  return (
    <section className="space-y-4">
      {/* Progress Summary & Client Header */}
      <div className="rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold capitalize text-[#1a1917] dark:text-slate-100">
              {activeClient === 'theodore' ? 'Theodore (Derick)' : activeClient} Tasks &amp; Action Items
            </h2>
            <p className="text-xs text-[#6b675e] dark:text-slate-400">
              Showing {filteredTasks.length} of {tasks.length} tasks · Overall completion {summary.avgPct}%
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeClient === 'patrick' && (clientState?.workSchedules?.length || 0) > 0 && (
              <button
                type="button"
                onClick={() => setShowWorkSchedule((s) => !s)}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
              >
                <Calendar className="h-3.5 w-3.5 text-[#1f7a4c]" />
                Work Schedules ({clientState?.workSchedules?.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowRunningNotes((s) => !s)}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
            >
              Shared Notes
            </button>
            <button
              type="button"
              onClick={openNewTask}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
            >
              <Plus className="h-4 w-4" />
              Add Task
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="flex items-center justify-between rounded-lg bg-[#efece4] px-2.5 py-1.5 dark:bg-slate-800/60">
            <span className="text-[11px] font-medium text-[#6b675e]">Open Tasks</span>
            <span className="text-sm font-bold tabular-nums">{summary.open}</span>
          </div>
          <div className="flex items-center justify-between rounded-lg bg-rose-50 px-2.5 py-1.5 dark:bg-rose-950/30">
            <span className="text-[11px] font-medium text-rose-700 dark:text-rose-300">Urgent Open</span>
            <span className="text-sm font-bold tabular-nums text-rose-700 dark:text-rose-300">{summary.urgent}</span>
          </div>
          <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-2.5 py-1.5 dark:bg-emerald-950/30">
            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Done</span>
            <span className="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">{summary.done}</span>
          </div>
          <div className="flex items-center justify-between rounded-lg bg-[#ecfdf5] px-2.5 py-1.5 dark:bg-teal-950/30">
            <span className="text-[11px] font-medium text-[#1f7a4c] dark:text-teal-300">Avg Progress</span>
            <span className="text-sm font-bold tabular-nums text-[#1f7a4c] dark:text-teal-300">{summary.avgPct}%</span>
          </div>
        </div>

        {/* Shared Running Notes Drawer */}
        {showRunningNotes && (
          <div className="mt-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
            <label className="mb-1 block text-xs font-semibold">Shared Client Notes ({activeClient})</label>
            <textarea
              rows={3}
              value={clientState?.notes || ''}
              onChange={(e) => updateClientState((prev) => ({ ...prev, notes: e.target.value }), { syncNow: false })}
              onBlur={() => updateClientState((prev) => prev, { syncNow: true })}
              placeholder="Write shared notes for this workspace (saves on blur)..."
              className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] p-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        )}

        {/* Patrick Work Schedule Viewer */}
        {showWorkSchedule && clientState?.workSchedules && (
          <div className="mt-3 space-y-2 rounded-xl border border-[#a7f3d0] bg-[#ecfdf5]/60 p-3 dark:border-teal-900 dark:bg-teal-950/20">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Weekly Work Schedules (Latest First)</h3>
              <button type="button" onClick={() => setShowWorkSchedule(false)} className="text-xs underline">
                Hide
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {clientState.workSchedules.slice(0, 4).map((ws) => (
                <div key={ws.id} className="rounded-lg border border-[#e3dfd4] bg-[#faf8f4] p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900">
                  <div className="flex justify-between font-semibold">
                    <span>Week of {formatDateNY(ws.weekStart)}</span>
                    <span>{ws.entries.reduce((s, e) => s + Number(e.hours || 0), 0)} hrs</span>
                  </div>
                  <div className="mt-1.5 space-y-0.5">
                    {ws.entries.map((ent) => (
                      <div key={ent.date} className="flex justify-between text-[#5c5953] dark:text-slate-400">
                        <span>{ent.day.slice(0, 3)} ({ent.date.slice(5)})</span>
                        <span>{ent.shift}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Filter Bar */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks, notes, owner, next action..."
              className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] py-2 pl-9 pr-3 text-sm outline-none focus:border-[#1f7a4c] dark:border-slate-700 dark:bg-slate-800"
            />
          </div>

          <div className="flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
            {(['Regular', 'Done', 'All'] as const).map((vm) => (
              <button
                key={vm}
                type="button"
                onClick={() => setViewMode(vm)}
                className={`touch-target rounded-lg px-3 py-1 text-xs font-semibold ${
                  viewMode === vm ? 'bg-[#faf8f4] text-[#1a1917] shadow-xs dark:bg-slate-700 dark:text-white' : 'text-[#5c5953] dark:text-slate-400'
                }`}
              >
                {vm}
              </button>
            ))}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="ALL">All Statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            aria-label="Filter by priority"
            className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="ALL">All Priorities</option>
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="max-w-[200px] rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="ALL">All Categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Task Groups */}
      {grouped.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#dcd8ce] bg-[#faf8f4] p-8 text-center text-sm text-[#6b675e] dark:border-slate-700 dark:bg-slate-900">
          No tasks match the current filter criteria.
        </div>
      ) : (
        <div className="space-y-3">
          {grouped.map(([category, items]) => {
            const collapsed = Boolean(collapsedGroups[category]);
            return (
              <div
                key={category}
                className="overflow-hidden rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] shadow-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <button
                  type="button"
                  onClick={() => setCollapsedGroups((g) => ({ ...g, [category]: !g[category] }))}
                  className="flex w-full items-center justify-between bg-[#efece4] px-4 py-2.5 text-left text-sm font-bold text-[#2c2a27] hover:bg-[#edeae2] dark:bg-slate-800/70 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="flex items-center gap-2">
                    {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    {category}
                  </span>
                  <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-[#4a463f] dark:bg-slate-700 dark:text-slate-200">
                    {items.length}
                  </span>
                </button>

                {!collapsed && (
                  <div className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                    {items.map((task) => (
                      <div key={task.id} className="p-3.5 hover:bg-[#efece4]/70 dark:hover:bg-slate-800/30">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                                  PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.Low
                                }`}
                              >
                                {task.priority}
                              </span>
                              <span className="rounded-md bg-[#edeae2] px-2 py-0.5 text-[11px] font-medium text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                                {task.status}
                              </span>
                              <span className="text-xs font-semibold tabular-nums text-[#1f7a4c] dark:text-teal-400">
                                {task.percent}%
                              </span>
                              {task.due && (
                                <span className="inline-flex items-center gap-1 text-xs text-[#6b675e]">
                                  <Clock className="h-3 w-3" />
                                  Due {formatDateNY(task.due)}
                                </span>
                              )}
                            </div>

                            <h3 className="text-sm font-semibold text-[#1a1917] dark:text-slate-100">{task.title}</h3>
                            {task.next && (
                              <p className="text-xs text-[#5c5953] dark:text-slate-300">
                                <span className="font-semibold">Next:</span> {task.next}
                              </p>
                            )}
                            {task.notes && (
                              <p className="line-clamp-2 text-xs text-[#6b675e] dark:text-slate-400">{task.notes}</p>
                            )}

                            {/* Nested Priority To-Do Checklist if present */}
                            {task.todoItems && task.todoItems.length > 0 && (
                              <div className="mt-2 space-y-1 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-2.5 dark:border-slate-700 dark:bg-slate-800/40">
                                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6b675e]">
                                  Checklist ({task.todoItems.filter((i) => i.status === 'Done').length}/{task.todoItems.length} Done)
                                </div>
                                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                                  {task.todoItems.slice(0, 8).map((td) => (
                                    <button
                                      key={td.id}
                                      type="button"
                                      onClick={() => toggleTodoItem(task, td.id)}
                                      className="flex items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-[#faf8f4] dark:hover:bg-slate-800"
                                    >
                                      <CheckCircle2
                                        className={`h-3.5 w-3.5 shrink-0 ${
                                          td.status === 'Done' ? 'text-emerald-600' : 'text-slate-400'
                                        }`}
                                      />
                                      <span className={td.status === 'Done' ? 'line-through text-slate-400' : ''}>
                                        {td.title}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setIsNewTask(false);
                                setEditingTask(task);
                              }}
                              className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#e3dfd4] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-medium hover:bg-[#edeae2] dark:border-slate-700 dark:bg-slate-800"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit / Notes ({task.comments?.length || 0})
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Task Editor & Comments Modal */}
      <Modal
        open={Boolean(editingTask)}
        onClose={() => setEditingTask(null)}
        title={isNewTask ? 'Add Task' : `Edit Task: ${editingTask?.title || ''}`}
        subtitle={`Actor: ${currentUser}`}
        size="lg"
      >
        {editingTask && (
          <form onSubmit={handleSaveTask} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold">Title</label>
                <input
                  required
                  value={editingTask.title}
                  onChange={(e) => setEditingTask({ ...editingTask, title: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Category</label>
                <input
                  value={editingTask.category}
                  onChange={(e) => setEditingTask({ ...editingTask, category: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Owner</label>
                <input
                  value={editingTask.owner}
                  onChange={(e) => setEditingTask({ ...editingTask, owner: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Status</label>
                <select
                  value={editingTask.status}
                  onChange={(e) => setEditingTask({ ...editingTask, status: e.target.value as TaskStatus })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Priority</label>
                <select
                  value={editingTask.priority}
                  onChange={(e) => setEditingTask({ ...editingTask, priority: e.target.value as TaskPriority })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  {PRIORITY_OPTIONS.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Due Date (ISO)</label>
                <input
                  type="date"
                  value={editingTask.due?.slice(0, 10) || ''}
                  onChange={(e) => setEditingTask({ ...editingTask, due: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Completion % ({editingTask.percent}%)</label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={editingTask.percent}
                  onChange={(e) => setEditingTask({ ...editingTask, percent: Number(e.target.value) })}
                  className="w-full accent-teal-700"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold">Next Action</label>
                <input
                  value={editingTask.next}
                  onChange={(e) => setEditingTask({ ...editingTask, next: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold">Notes</label>
                <textarea
                  rows={3}
                  value={editingTask.notes}
                  onChange={(e) => setEditingTask({ ...editingTask, notes: e.target.value })}
                  className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>

            {!isNewTask && (
              <div className="space-y-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-700 dark:bg-slate-800/50">
                <div className="text-xs font-semibold">Comments &amp; Actor Attribution</div>
                <div className="flex gap-2">
                  <input
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder={`Add comment as ${currentUser}...`}
                    className="flex-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleAddComment}
                    className="touch-target inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    Post
                  </button>
                </div>
                <div className="max-h-40 space-y-1.5 overflow-y-auto">
                  {(editingTask.comments || []).map((c) => (
                    <div key={c.id} className="rounded-lg bg-[#faf8f4] p-2 text-xs dark:bg-slate-900">
                      <div className="flex justify-between text-[11px] text-[#6b675e]">
                        <span className="font-semibold text-[#4a463f] dark:text-slate-300">{c.author || c.authorEmail}</span>
                        <span>{formatDateTimeNY(c.createdAt)}</span>
                      </div>
                      <p className="mt-0.5 text-[#2c2a27] dark:text-slate-200">{c.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              {!isNewTask ? (
                <button
                  type="button"
                  onClick={() => setPendingDeleteTask(editingTask)}
                  className="touch-target inline-flex items-center gap-1 rounded-xl border border-rose-300 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Task
                </button>
              ) : (
                <div />
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTask(null)}
                  className="touch-target rounded-xl border border-[#dcd8ce] px-4 py-2 text-xs font-semibold dark:border-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="touch-target rounded-xl bg-[#1f7a4c] px-5 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  Save Task
                </button>
              </div>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingDeleteTask)}
        onClose={() => setPendingDeleteTask(null)}
        onConfirm={() => (pendingDeleteTask ? handleDeleteTask(pendingDeleteTask) : undefined)}
        title="Confirm Task Deletion"
        subtitle={pendingDeleteTask ? `${pendingDeleteTask.category || 'Uncategorized'} · ${pendingDeleteTask.status}` : undefined}
        message={
          pendingDeleteTask ? (
            <>
              Are you sure you want to delete task <strong>{pendingDeleteTask.title}</strong>?
            </>
          ) : null
        }
        warningNote="This deletion will be permanently recorded in task history."
        summaryItems={
          pendingDeleteTask
            ? [
                { label: 'Owner', value: pendingDeleteTask.owner || activeClient },
                { label: 'Priority', value: pendingDeleteTask.priority },
                { label: 'Progress', value: `${pendingDeleteTask.percent}%` },
              ]
            : []
        }
        confirmLabel="Delete Task"
      />
    </section>
  );
};
