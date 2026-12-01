// Live sessions: one `opencode acp` child process per session, keyed by
// plan directory name plus role. Spawning is lazy on the first prompt,
// except the eager executing start after approval.
use std::collections::HashMap;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::AppHandle;

use crate::acp::{self, AcpAgent, AcpAgentConfig, Agent, Client, ConnectionTo};
use crate::error_hint::classify_error;
use crate::opencode;
use crate::plans;
use crate::types::{AgentError, AppEvent, CompletionView, SessionKey, SessionRole};

use super::AgentManager;
use super::BackendState;
use super::config::{config_views, pin_agent_mode, reapply_defaults};
use super::permissions::handle_permission_request;
use super::plans_list::push_sorted;
use super::start::{
    ENSURE_LIVE_TIMEOUT, HISTORY_TIMEOUT, HistoryGuard, WARM_TIMEOUT, WarmGuard, wait_until,
};
use super::turns::handle_notification;
use super::{check_current, emit_event, incarnation, lock_backend, map_startup_error, set_failed};

/// User decision for one permission card.
#[derive(Debug, Clone)]
pub(crate) enum PermissionDecision {
    Selected(String),
    Cancelled,
}

/// Role phases: sessions only run on active plans.
pub(crate) fn role_phase(role: SessionRole) -> plans::Phase {
    match role {
        SessionRole::Scoping => plans::Phase::Scoping,
        SessionRole::Executing => plans::Phase::Executing,
        SessionRole::Evergreening => plans::Phase::Evergreening,
        SessionRole::Rebasing => plans::Phase::Rebasing,
    }
}

/// Plan owned by one live session.
#[derive(Debug, Clone)]
pub(crate) struct ActivePlan {
    pub(crate) name: String,
    pub(crate) phase: plans::Phase,
}

impl ActivePlan {
    pub(crate) fn new(name: String, phase: plans::Phase) -> Self {
        ActivePlan { name, phase }
    }

    /// Plan for one session key: the role decides the phase. Pure.
    pub(crate) fn for_session(session: &SessionKey) -> Self {
        ActivePlan::new(session.plan.clone(), role_phase(session.role))
    }

    pub(crate) fn role(&self) -> Option<SessionRole> {
        match self.phase {
            plans::Phase::Scoping => Some(SessionRole::Scoping),
            plans::Phase::Executing => Some(SessionRole::Executing),
            plans::Phase::Evergreening => Some(SessionRole::Evergreening),
            plans::Phase::Rebasing => Some(SessionRole::Rebasing),
            plans::Phase::Queued | plans::Phase::Completed | plans::Phase::Cancelled => None,
        }
    }

    pub(crate) fn key(&self) -> Option<SessionKey> {
        Some(SessionKey {
            plan: self.name.clone(),
            role: self.role()?,
        })
    }

    /// Working directory for the session: the plan worktree for executing,
    /// queued, evergreening, and rebasing plans, the main root for scoping
    /// plans. Plan files always stay in the main checkout; only the agent's
    /// cwd moves.
    pub(crate) fn cwd(&self, repo_root: &Path) -> PathBuf {
        match self.phase {
            plans::Phase::Executing
            | plans::Phase::Queued
            | plans::Phase::Evergreening
            | plans::Phase::Rebasing => crate::worktrees::worktree_path(repo_root, &self.name),
            plans::Phase::Scoping | plans::Phase::Completed | plans::Phase::Cancelled => {
                repo_root.to_path_buf()
            }
        }
    }

    pub(crate) fn plan_ref(&self) -> plans::PlanRef {
        plans::PlanRef {
            name: self.name.clone(),
            phase: self.phase,
        }
    }
}

/// Role instructions for a fresh agent session, written to the
/// `instructions` file. Pure: placeholders filled, no IO. Scoping uses the
/// repo-relative display path, executing the absolute plan dir, rebasing the
/// worktree path plus branches, evergreening those plus the landed commits.
/// `status` carries fresh worktree coordinates when the caller already holds
/// them (transition core); without it the coordinates derive from the plan
/// name and checkout branch with empty commits. Prefer
/// `instructions_text_for`, which fetches the live status.
pub(crate) fn spawn_instructions_text(
    plan: &ActivePlan,
    repo_root: &Path,
    checkout_branch: &str,
    status: Option<&super::WorktreeLive>,
) -> String {
    match plan.phase {
        plans::Phase::Scoping => {
            let display = opencode::plan_display(&plan.plan_ref());
            opencode::scoping_instructions(&display)
        }
        plans::Phase::Executing => {
            let plan_dir_abs = plan
                .plan_ref()
                .path(repo_root)
                .to_string_lossy()
                .to_string();
            opencode::executing_instructions(&plan_dir_abs)
        }
        plans::Phase::Rebasing => {
            let plan_md_abs = plan
                .plan_ref()
                .plan_md(repo_root)
                .to_string_lossy()
                .to_string();
            let coords = worktree_coords(repo_root, checkout_branch, &plan.name, status);
            opencode::rebasing_instructions(
                &coords.branch,
                &coords.target,
                &coords.path,
                &plan_md_abs,
            )
        }
        plans::Phase::Evergreening => {
            let plan_md_abs = plan
                .plan_ref()
                .plan_md(repo_root)
                .to_string_lossy()
                .to_string();
            let coords = worktree_coords(repo_root, checkout_branch, &plan.name, status);
            let commits = status
                .map(|live| live.commits.join("\n"))
                .unwrap_or_default();
            opencode::evergreening_instructions(
                &coords.path,
                &coords.branch,
                &plan_md_abs,
                &coords.target,
                &commits,
            )
        }
        plans::Phase::Queued | plans::Phase::Completed | plans::Phase::Cancelled => {
            unreachable!("spawn never runs for finished plans")
        }
    }
}

/// Named worktree coordinates for instructions text. Pure.
struct WorktreeCoords {
    branch: String,
    target: String,
    path: String,
}

/// Worktree coordinates for instructions text: the live status when the caller
/// holds it, else derived from the plan name and checkout branch. Pure.
fn worktree_coords(
    repo_root: &Path,
    checkout_branch: &str,
    plan_name: &str,
    status: Option<&super::WorktreeLive>,
) -> WorktreeCoords {
    match status {
        Some(live) => WorktreeCoords {
            branch: live.worktree_branch.clone(),
            target: live.target_branch.clone(),
            path: live.path.to_string_lossy().to_string(),
        },
        None => WorktreeCoords {
            branch: crate::worktrees::branch_name(plan_name),
            target: checkout_branch.to_string(),
            path: crate::worktrees::worktree_path(repo_root, plan_name)
                .to_string_lossy()
                .to_string(),
        },
    }
}

impl AgentManager {
    /// Role instructions for spawning or reloading: live worktree
    /// coordinates for rebasing and evergreening, derived coordinates when
    /// the worktree is gone so spawning never blocks on status.
    pub(crate) fn instructions_text_for(
        &self,
        window: &str,
        repo_root: &Path,
        branch: &str,
        plan: &ActivePlan,
    ) -> String {
        let status = if matches!(
            plan.phase,
            plans::Phase::Rebasing | plans::Phase::Evergreening
        ) {
            match self.worktree_status_for(window, repo_root, &plan.name) {
                Ok(live) => Some(live),
                Err(error) => {
                    log::warn!(
                        "loaded {} {} uses derived coordinates: {error}",
                        plan.phase.dir_name(),
                        plan.name
                    );
                    None
                }
            }
        } else {
            None
        };
        spawn_instructions_text(plan, repo_root, branch, status.as_ref())
    }
}

/// One live agent session: its own `opencode acp` process, connection, ACP
/// session id, and turn state.
pub(crate) struct LiveSession {
    pub(crate) connection: Option<ConnectionTo<Agent>>,
    pub(crate) supports_close: bool,
    pub(crate) session_id: Option<String>,
    pub(crate) working: bool,
    pub(crate) approval: bool,
    pub(crate) failed: bool,
    pub(crate) last_prompt: Option<String>,
    pub(crate) last_roles: crate::repo_state::RepoState,
    pub(crate) pending: HashMap<String, tokio::sync::oneshot::Sender<PermissionDecision>>,
    pub(crate) todos: Vec<crate::types::TodoView>,
    pub(crate) todos_started_at: Option<std::time::SystemTime>,
    pub(crate) cost: f64,
    pub(crate) ctx_pct: f64,
    pub(crate) tool_calls: HashMap<String, crate::acp::ToolCall>,
    /// Merged leading-slash completions: catalog commands plus local
    /// skills. The ghost reads the emitted copy before any keystroke.
    pub(crate) completions: Vec<CompletionView>,
}

impl LiveSession {
    pub(crate) fn fresh(roles: crate::repo_state::RepoState) -> Self {
        LiveSession {
            connection: None,
            supports_close: false,
            session_id: None,
            working: false,
            approval: false,
            failed: false,
            last_prompt: None,
            last_roles: roles,
            pending: HashMap::new(),
            todos: Vec::new(),
            todos_started_at: None,
            cost: 0.0,
            ctx_pct: 0.0,
            tool_calls: HashMap::new(),
            completions: Vec::new(),
        }
    }

    pub(crate) fn is_live(&self) -> bool {
        self.session_id.is_some()
            && self
                .connection
                .as_ref()
                .map(|connection| !connection.is_incoming_closed())
                .unwrap_or(false)
    }
}

/// One completion row from an ACP catalog command. The `input` hint has
/// no use in a plain-text box, so it is dropped at the boundary. Pure.
pub(crate) fn completion_of(command: &crate::acp::AvailableCommand) -> CompletionView {
    CompletionView {
        name: command.name.clone(),
        description: command.description.clone(),
    }
}

/// Merge the ACP catalog with local skills into one completion list:
/// catalog order first, skills appended for IDs the catalog lacks.
/// Command-wins on ID collision, exactly as OpenCode lists it. Pure.
pub(crate) fn merge_completions(
    catalog: &[CompletionView],
    skills: &[CompletionView],
) -> Vec<CompletionView> {
    let mut seen: HashSet<&str> = catalog.iter().map(|entry| entry.name.as_str()).collect();
    let mut merged = catalog.to_vec();
    for skill in skills {
        if seen.insert(skill.name.as_str()) {
            merged.push(skill.clone());
        }
    }
    merged
}

/// Store the catalog merged with this window's skills and emit it: the
/// single route for `AvailableCommandsUpdate` and session spawns, so
/// catalog and skills merge in exactly one place. An empty catalog
/// refreshes to the skill list alone.
pub(crate) fn refresh_catalog_completions(
    state: &Mutex<BackendState>,
    app: &AppHandle,
    window: &str,
    key: &SessionKey,
    catalog: &[CompletionView],
) {
    let merged = match super::lock_backend(state) {
        Some(backend) => match backend.windows.get(window) {
            Some(win) => merge_completions(catalog, &win.skills),
            None => catalog.to_vec(),
        },
        None => catalog.to_vec(),
    };
    refresh_completions(state, app, window, key, merged);
}

/// Store the merged completion list for one session and emit it so the
/// ghost has data before any keystroke. Single store-and-emit primitive
/// under the catalog merge above: callers pass the already-merged list.
pub(crate) fn refresh_completions(
    state: &Mutex<BackendState>,
    app: &AppHandle,
    window: &str,
    key: &SessionKey,
    commands: Vec<CompletionView>,
) {
    if let Some(mut backend) = super::lock_backend(state)
        && let Some(win) = backend.windows.get_mut(window)
        && let Some(session) = win.sessions.get_mut(key)
    {
        session.completions = commands.clone();
    }
    super::emit_event(
        app,
        window,
        AppEvent::AvailableCommands {
            session: key.clone(),
            commands,
        },
    );
}

impl AgentManager {
    /// Shut down one live session and forget it. Its transcript stays
    /// frontend-side; the row turns gray.
    pub(crate) async fn drop_live(&self, window: &str, key: &SessionKey) {
        let snapshot = self.session_snapshot_for(window, key);
        opencode::remove_instructions_file(window, key);
        match lock_backend(&self.state) {
            Some(mut backend) => {
                if let Some(win) = backend.windows.get_mut(window) {
                    if let Some(session) = win.sessions.get_mut(key) {
                        session.connection = None;
                        session.session_id = None;
                        for (_, sender) in session.pending.drain() {
                            if sender.send(PermissionDecision::Cancelled).is_err() {
                                log::debug!("pending permission receiver gone during drop");
                            }
                        }
                    }
                    win.sessions.remove(key);
                }
                backend.recompute_awake();
            }
            None => {
                log::warn!("failed to drop live session: state poisoned");
            }
        }
        if let Some((connection, id, supports_close, _)) = snapshot
            && supports_close
            && let Err(error) = connection
                .send_request(acp::CloseSessionRequest::new(acp::SessionId::new(
                    id.as_str(),
                )))
                .block_task()
                .await
        {
            log::warn!("failed to close previous session {id}: {error}");
        }
    }

    /// Spawn a fresh agent process scoped to one plan and open a session on
    /// it with role instructions via the `instructions` file: pin the agent
    /// mode, then reapply defaults via `config::reapply_defaults`. Shared
    /// by lazy first prompts and the eager executing start.
    pub(crate) async fn spawn_session(
        &self,
        window: &str,
        repo_root: &Path,
        branch: &str,
        plan: ActivePlan,
        agent: &str,
        instructions: &str,
    ) -> Result<(ConnectionTo<Agent>, String, SessionKey), AgentError> {
        let spawn_start = std::time::Instant::now();
        let key = plan.key().ok_or_else(|| AgentError::RequestFailed {
            raw: "cannot open a session for a finished plan".to_string(),
        })?;
        let effective = self.config_defaults(repo_root);
        let env = opencode::session_env(window, &key, &plan.plan_ref(), instructions);
        let connection = self.ensure_connection_for(window, &key, env).await?;
        let cwd = plan.cwd(repo_root);
        let response = connection
            .send_request(acp::build_new_session_request(&cwd))
            .block_task()
            .await
            .map_err(|error| AgentError::RequestFailed {
                raw: error.to_string(),
            })?;
        let session_id = response.session_id.to_string();
        let options =
            pin_agent_mode(&connection, &acp::SessionId::new(session_id.clone()), agent).await?;
        let (options, applied) = reapply_defaults(
            &connection,
            &acp::SessionId::new(session_id.clone()),
            options,
            &effective,
        )
        .await;
        {
            let mut backend = lock_backend(&self.state).expect("state poisoned");
            let state = backend.ensure_window(window);
            let supports_close = state
                .sessions
                .get(&key)
                .map(|session| session.supports_close)
                .unwrap_or(false);
            state.sessions.insert(
                key.clone(),
                LiveSession {
                    connection: Some(connection.clone()),
                    supports_close,
                    session_id: Some(session_id.clone()),
                    working: false,
                    approval: false,
                    failed: false,
                    last_prompt: None,
                    last_roles: applied,
                    pending: HashMap::new(),
                    todos: Vec::new(),
                    todos_started_at: None,
                    cost: 0.0,
                    ctx_pct: 0.0,
                    tool_calls: HashMap::new(),
                    completions: Vec::new(),
                },
            );
            state.repo_root = Some(repo_root.to_path_buf());
            state.checkout_branch = branch.to_string();
            backend.recompute_awake();
        }
        super::session_ids::record_session(repo_root, &key, &session_id);
        log::info!(
            "spawned session {} {:?} in {:?}",
            key.plan,
            key.role,
            spawn_start.elapsed()
        );
        emit_event(
            &self.app,
            window,
            AppEvent::SessionReset {
                session: key.clone(),
            },
        );
        emit_event(
            &self.app,
            window,
            AppEvent::ConfigOptions {
                session: key.clone(),
                options,
            },
        );
        Ok((connection, session_id, key))
    }

    /// Live connection for one session, spawning lazily on the first
    /// prompt: same plan directory, mode pin, default model/effort
    /// reapplied. Single-flights against a racing warm: one spawner wins,
    /// the other polls for liveness.
    pub(crate) async fn ensure_live(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Result<(ConnectionTo<Agent>, String), AgentError> {
        if let Some(live) = self.live_snapshot_for(window, key) {
            return Ok(live);
        }
        if let Some(_guard) = WarmGuard::claim(&self.state, window, key) {
            log::debug!("ensure_live claimed {} {:?}", key.plan, key.role);
            return self.ensure_live_claimed(window, key).await;
        }
        let start = std::time::Instant::now();
        loop {
            let remaining = ENSURE_LIVE_TIMEOUT.saturating_sub(start.elapsed());
            let settled = wait_until(remaining, || {
                self.live_snapshot_for(window, key).is_some()
                    || !super::start::is_warming(&self.state, window, key)
            })
            .await;
            if let Some(live) = self.live_snapshot_for(window, key) {
                log::debug!(
                    "ensure_live polled {} {:?} in {:?}",
                    key.plan,
                    key.role,
                    start.elapsed()
                );
                return Ok(live);
            }
            if !super::start::is_warming(&self.state, window, key)
                && let Some(_guard) = WarmGuard::claim(&self.state, window, key)
            {
                log::debug!(
                    "ensure_live reclaimed {} {:?} in {:?}",
                    key.plan,
                    key.role,
                    start.elapsed()
                );
                return self.ensure_live_claimed(window, key).await;
            }
            if !settled || start.elapsed() >= ENSURE_LIVE_TIMEOUT {
                if let Some(live) = self.live_snapshot_for(window, key) {
                    return Ok(live);
                }
                self.log_start_timeout("ensure_live", window, key, start.elapsed());
                return Err(AgentError::RequestFailed {
                    raw: "agent is still starting, try again".to_string(),
                });
            }
        }
    }

    /// One warn-log for every start wait that expires: which wait, which
    /// session, how long, plus whether a warm still holds the slot and
    /// whether any session row exists. Same shape for live, history, and
    /// warm waits so the log greps uniformly.
    fn log_start_timeout(
        &self,
        wait: &str,
        window: &str,
        key: &SessionKey,
        elapsed: std::time::Duration,
    ) {
        log::warn!(
            "{wait} timeout window={window} {} {:?} after {elapsed:?}: still_warming={} snapshot_present={}",
            key.plan,
            key.role,
            super::start::is_warming(&self.state, window, key),
            self.session_snapshot_for(window, key).is_some()
        );
    }

    /// Spawn path assuming the warm claim is already held. Shared by
    /// `ensure_live` (which claims) and `warm_session` (which holds its
    /// own claim). Pending scoping names spawn without a directory; the
    /// first prompt materializes it later. Warmed sessions compute the same
    /// instructions text as the transition core so the agent wakes with the
    /// full role instructions and no prompt yet.
    pub(crate) async fn ensure_live_claimed(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Result<(ConnectionTo<Agent>, String), AgentError> {
        let (repo_root, branch) =
            self.reopen_snapshot(window)
                .ok_or_else(|| AgentError::NoSession {
                    raw: "open a repository first".to_string(),
                })?;
        let plan_ref = plans::PlanRef {
            name: key.plan.clone(),
            phase: role_phase(key.role),
        };
        let is_pending =
            key.role == SessionRole::Scoping && self.is_pending_scoping(window, &key.plan);
        if !plan_ref.path(&repo_root).is_dir() && !is_pending {
            return Err(AgentError::NoSession {
                raw: "plan is gone".to_string(),
            });
        }
        let plan = ActivePlan::for_session(key);
        let instructions = self.instructions_text_for(window, &repo_root, &branch, &plan);
        let agent = opencode::agent_for(key.role);
        let (connection, session_id, _) = self
            .spawn_session(window, &repo_root, &branch, plan, agent, &instructions)
            .await?;
        // Fresh sessions start with the skill list alone: the catalog
        // merges in when the server sends it.
        refresh_catalog_completions(&self.state, &self.app, window, key, &[]);
        Ok((connection, session_id))
    }

    /// Restore a past session's history via `session/load`: the replay
    /// streams through the same global notification path as live turns, so
    /// the transcript rebuilds with no extra mapping except user bubbles. Single-flights
    /// on the history slot; a live turn owns its session, so replays never
    /// run over a working key. Finished plans replay read-only history the
    /// same way. Plans without a persisted ID have no past at all (a
    /// brand-new plan), so a live session starts instead and the transcript
    /// stays empty.
    pub async fn load_history(&self, window: &str, session: SessionKey) -> Result<(), AgentError> {
        log::info!(
            "load_history window={window} session={}::{:?}",
            session.plan,
            session.role
        );
        // Serialize a racing warm: history replays wait for the connection
        // to settle instead of silently skipping and leaving the transcript
        // empty forever under the fire-once `useSessionStart`.
        if super::start::is_warming(&self.state, window, &session) {
            let wait_start = std::time::Instant::now();
            let settled =
                super::start::wait_while_warming(&self.state, window, &session, WARM_TIMEOUT).await;
            if !settled {
                self.log_start_timeout("history wait", window, &session, wait_start.elapsed());
                let raw = "agent is still starting, try again".to_string();
                self.emit_history_failed(window, &session, raw.clone());
                return Err(AgentError::RequestFailed { raw });
            }
        }
        let Some(history_guard) = HistoryGuard::claim(&self.state, window, &session) else {
            return Ok(());
        };
        // Guard drop aborts on early return: a missing repo no longer wedges
        // the key on `history_loading` forever.
        let (repo_root, branch) =
            self.reopen_snapshot(window)
                .ok_or_else(|| AgentError::NoSession {
                    raw: "open a repository first".to_string(),
                })?;
        emit_event(
            &self.app,
            window,
            AppEvent::HistoryPreparing {
                session: session.clone(),
            },
        );
        emit_event(
            &self.app,
            window,
            AppEvent::SessionReset {
                session: session.clone(),
            },
        );
        // After HistoryPreparing so the spinner covers the slow replay.
        // HistoryBegin only follows when past exists and the connection is
        // ready, just before `session/load`; empty keys finish without it.
        let Some(session_id) = super::session_ids::resolve(&repo_root, &session) else {
            return self
                .finish_empty_history(window, session, history_guard)
                .await;
        };
        let plan = ActivePlan::for_session(&session);
        let instructions = self.instructions_text_for(window, &repo_root, &branch, &plan);
        let env = opencode::session_env(window, &session, &plan.plan_ref(), &instructions);
        let connection = match self.ensure_connection_for(window, &session, env).await {
            Ok(connection) => connection,
            Err(error) => {
                let raw = error.to_string();
                history_guard.fail();
                self.emit_history_failed(window, &session, raw.clone());
                return Err(error);
            }
        };
        if let Some(mut backend) = lock_backend(&self.state)
            && let Some(win) = backend.windows.get_mut(window)
            && let Some(live) = win.sessions.get_mut(&session)
        {
            live.session_id = Some(session_id.clone());
        }
        emit_event(
            &self.app,
            window,
            AppEvent::HistoryBegin {
                session: session.clone(),
            },
        );
        let cwd = plan.cwd(&repo_root);
        match connection
            .send_request(acp::build_load_session_request(&session_id, &cwd))
            .block_task()
            .await
        {
            Ok(response) => {
                let views = config_views(&response.config_options.unwrap_or_default());
                let roles = crate::repo_state::roles_from_options(&views);
                if let Some(mut backend) = lock_backend(&self.state)
                    && let Some(win) = backend.windows.get_mut(window)
                    && let Some(live) = win.sessions.get_mut(&session)
                {
                    live.last_roles = roles;
                }
                history_guard.finish();
                emit_event(
                    &self.app,
                    window,
                    AppEvent::ConfigOptions {
                        session: session.clone(),
                        options: views,
                    },
                );
                log::info!(
                    "HistoryDone window={window} session={}::{:?}",
                    session.plan,
                    session.role
                );
                emit_event(&self.app, window, AppEvent::HistoryDone { session });
                self.push_plans(window);
                Ok(())
            }
            Err(error) => {
                let raw = error.to_string();
                history_guard.fail();
                self.emit_history_failed(window, &session, raw.clone());
                Err(AgentError::RequestFailed { raw })
            }
        }
    }

    /// Empty-history path for keys with no saved session: a brand-new plan
    /// gets a live connection and an empty transcript instead of an error
    /// bar, going straight to `ConfigOptions` + `HistoryDone` without ever
    /// emitting `HistoryBegin`. Finished plans never say "plan is gone":
    /// with no saved past they fail with an honest non-retryable
    /// reason instead. Queued plans and rebasing plans before their agent
    /// spawned finish with `HistoryDone` and no live session, so viewing
    /// them never mints a phantom agent.
    ///
    /// Holds both guards explicitly and spawns without polling: the history
    /// guard arrives held from `load_history`, the warm guard is taken here
    /// beside it. No contender: a racing `send_prompt` blocks in
    /// `wait_for_history` first, and a racing `warm_session` skips started
    /// histories, so the double-hold is the single spawner.
    async fn finish_empty_history(
        &self,
        window: &str,
        session: SessionKey,
        history_guard: HistoryGuard,
    ) -> Result<(), AgentError> {
        if let Some((repo_root, _)) = self.reopen_snapshot(window) {
            if crate::plans::is_finished(&repo_root, &session.plan) {
                let raw = "no saved session found for this plan - it predates session recording or its session was pruned"
                    .to_string();
                history_guard.fail();
                self.emit_history_failed(window, &session, raw.clone());
                return Err(AgentError::RequestFailed { raw });
            }
            // Queued owns no session; rebasing is move-only until its agent
            // spawns. Keys with a stored ID replay through
            // `ensure_live_claimed` below.
            if super::queue::is_queued(&repo_root, &session)
                || super::queue::is_rebasing(&repo_root, &session)
            {
                history_guard.finish();
                log::info!(
                    "HistoryDone window={window} session={}::{:?} held with no session yet",
                    session.plan,
                    session.role
                );
                emit_event(&self.app, window, AppEvent::HistoryDone { session });
                return Ok(());
            }
        }
        let Some(warm_guard) = WarmGuard::claim(&self.state, window, &session) else {
            let raw = "agent is still starting, try again".to_string();
            history_guard.fail();
            self.emit_history_failed(window, &session, raw.clone());
            return Err(AgentError::RequestFailed { raw });
        };
        let result = self.ensure_live_claimed(window, &session).await;
        drop(warm_guard);
        match result {
            Ok(_) => {
                history_guard.finish();
                log::info!(
                    "HistoryDone window={window} session={}::{:?} empty",
                    session.plan,
                    session.role
                );
                emit_event(&self.app, window, AppEvent::HistoryDone { session });
                Ok(())
            }
            Err(error) => {
                let raw = error.to_string();
                history_guard.fail();
                self.emit_history_failed(window, &session, raw.clone());
                Err(error)
            }
        }
    }

    /// Emit one history failure bar with the classified hint. The guard
    /// already settled the single-flight; the partial replay stays in the
    /// transcript and a retry clears it on `HistoryPreparing`.
    fn emit_history_failed(&self, window: &str, session: &SessionKey, raw: String) {
        log::info!(
            "HistoryFailed window={window} session={}::{:?} raw={raw}",
            session.plan,
            session.role
        );
        let hint = classify_error(&raw);
        emit_event(
            &self.app,
            window,
            AppEvent::HistoryFailed {
                session: session.clone(),
                raw,
                hint: hint.text,
                retryable: hint.retryable,
            },
        );
    }

    /// Wait for an in-flight history replay to settle. Prompts never
    /// interleave a live turn with the replay; on timeout the caller
    /// refuses instead.
    pub(crate) async fn wait_for_history(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Result<(), AgentError> {
        let wait_start = std::time::Instant::now();
        let settled =
            super::start::wait_while_history_loading(&self.state, window, key, HISTORY_TIMEOUT)
                .await;
        if settled {
            return Ok(());
        }
        self.log_start_timeout("history wait", window, key, wait_start.elapsed());
        Err(AgentError::RequestFailed {
            raw: "history is still loading, try again".to_string(),
        })
    }

    /// Current repository root, when a session is open.
    pub fn current_repo(&self, window: &str) -> Option<PathBuf> {
        self.with_window(window, |win| win.repo_root.clone())?
    }

    /// True while a scoping name is still a reserved pending session.
    pub(crate) fn is_pending_scoping(&self, window: &str, name: &str) -> bool {
        self.with_window(window, |win| win.pending_scoping.contains_key(name))
            .unwrap_or(false)
    }

    /// Ensure a live, initialized connection for one session. Spawns a fresh
    /// `opencode acp` process per session, reuses it for later turns, and
    /// respawns after a closed transport. `extra_env` (agent definitions)
    /// merges over the process environment.
    async fn ensure_connection_for(
        &self,
        window: &str,
        key: &SessionKey,
        extra_env: HashMap<String, String>,
    ) -> Result<ConnectionTo<Agent>, AgentError> {
        if let Some(connection) = self.connection_snapshot_for(window, key) {
            if !connection.is_incoming_closed() {
                return Ok(connection);
            }
            match lock_backend(&self.state) {
                Some(mut backend) => {
                    if let Some(win) = backend.windows.get_mut(window)
                        && let Some(session) = win.sessions.get_mut(key)
                    {
                        session.connection = None;
                    }
                }
                None => {
                    log::warn!("failed to drop closed agent connection: state poisoned");
                }
            }
        }
        let binary = acp::resolve_opencode_binary()?;
        let path_value = acp::agent_path_value();
        log::info!(
            "spawning window={window} session={}::{:?} {} with PATH={}",
            key.plan,
            key.role,
            binary.display(),
            path_value
        );
        let spawn = incarnation(&self.state, window);
        let mut env = HashMap::from([("PATH".to_string(), path_value)]);
        env.extend(extra_env);
        let config = AcpAgentConfig::new(binary).arg("acp").envs(env);
        let agent = AcpAgent::new(config);
        let exit_incarnation = spawn.clone();
        let slot = Arc::clone(&self.state);
        let slot_window = window.to_string();
        let notify_state = Arc::clone(&self.state);
        let notify_window = window.to_string();
        let notify_app = self.app.clone();
        let notify_key = key.clone();
        let notify_incarnation = spawn.clone();
        let ask_incarnation = spawn;
        let ask_state = Arc::clone(&self.state);
        let ask_window = window.to_string();
        let ask_app = self.app.clone();
        let ask_key = key.clone();
        let exit_app = self.app.clone();
        let exit_window = window.to_string();
        let exit_key = key.clone();
        let slot_key = key.clone();
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let ready = Arc::new(Mutex::new(Some(ready_tx)));
        let ready_for_handler = Arc::clone(&ready);
        let ready_for_error = Arc::clone(&ready);

        tauri::async_runtime::spawn(async move {
            let result = Client
                .v1()
                .on_receive_notification(
                    move |notification: acp::SessionNotification, _cx| {
                        let state = Arc::clone(&notify_state);
                        let app = notify_app.clone();
                        let window = notify_window.clone();
                        let key = notify_key.clone();
                        let incarnation = notify_incarnation.clone();
                        async move {
                            match incarnation {
                                Some(expected) => handle_notification(
                                    &state,
                                    &app,
                                    &window,
                                    &key,
                                    &notification,
                                    &expected,
                                ),
                                None => {
                                    log::warn!(
                                        "dropping notification window={window}: window closed at spawn"
                                    );
                                }
                            }
                            Ok(())
                        }
                    },
                    acp::on_receive_notification!(),
                )
                .on_receive_request(
                    move |request: acp::RequestPermissionRequest, responder, _cx| {
                        let state = Arc::clone(&ask_state);
                        let app = ask_app.clone();
                        let window = ask_window.clone();
                        let key = ask_key.clone();
                        let incarnation = ask_incarnation.clone();
                        async move {
                            match incarnation {
                                Some(expected) => handle_permission_request(
                                    &state,
                                    &app,
                                    &window,
                                    &key,
                                    request,
                                    responder,
                                    &expected,
                                )
                                .await,
                                None => {
                                    log::warn!(
                                        "dropping permission window={window}: window closed at spawn"
                                    );
                                }
                            }
                            Ok(())
                        }
                    },
                    acp::on_receive_request!(),
                )
                .connect_with(agent, |connection: ConnectionTo<Agent>| {
                    let slot = Arc::clone(&slot);
                    let ready = Arc::clone(&ready_for_handler);
                    let window = slot_window.clone();
                    let key = slot_key.clone();
                    async move {
                        let init_response = connection
                            .send_request(acp::build_initialize_request())
                            .block_task()
                            .await
                            .map_err(|error| acp::internal_error(error.to_string()))?;
                        {
                            let Some(mut backend) = lock_backend(&slot) else {
                                return Err(acp::internal_error(
                                    "agent state lock poisoned".to_string(),
                                ));
                            };
                            // A window closed mid-spawn owns nothing: skip the
                            // insert instead of resurrecting it.
                            let Some(win) = backend.windows.get_mut(&window) else {
                                return Err(acp::internal_error(format!(
                                    "window {window} closed during agent startup"
                                )));
                            };
                            let supports_close = init_response
                                .agent_capabilities
                                .session_capabilities
                                .close
                                .is_some();
                            match win.sessions.get_mut(&key) {
                                Some(session) => {
                                    session.connection = Some(connection.clone());
                                    session.supports_close = supports_close;
                                }
                                None => {
                                    let mut fresh = LiveSession::fresh(crate::repo_state::RepoState::default(),
                                    );
                                    fresh.connection = Some(connection.clone());
                                    fresh.supports_close = supports_close;
                                    win.sessions.insert(key.clone(), fresh);
                                }
                            }
                            backend.recompute_awake();
                        }
                        if let Some(tx) = ready.lock().expect("ready poisoned").take()
                            && tx.send(Ok(())).is_err()
                        {
                            log::debug!("agent ready receiver gone during initialize");
                        }
                        connection.incoming_closed().await;
                        Ok(())
                    }
                })
                .await;
            if let Err(error) = result {
                let raw = error.to_string();
                if let Some(expected) = exit_incarnation.clone()
                    && !check_current(&slot, &exit_window, &expected)
                {
                    if let Some(tx) = ready_for_error.lock().expect("ready poisoned").take() {
                        let _ = tx.send(Err(raw));
                    }
                    return;
                }
                if let Some(tx) = ready_for_error.lock().expect("ready poisoned").take() {
                    let hint = classify_error(&raw);
                    // Startup failures land on the failed flag so the row
                    // dot turns red even before any prompt ran.
                    set_failed(&slot, &exit_window, &exit_key, true);
                    push_sorted(&slot, &exit_app, &exit_window);
                    log::info!(
                        "AgentExited window={exit_window} session={}::{:?} raw={raw}",
                        exit_key.plan,
                        exit_key.role
                    );
                    emit_event(
                        &exit_app,
                        &exit_window,
                        AppEvent::AgentExited {
                            session: exit_key,
                            raw: raw.clone(),
                            hint: hint.text,
                            retryable: hint.retryable,
                        },
                    );
                    if tx.send(Err(raw)).is_err() {
                        log::debug!("agent startup receiver gone");
                    }
                } else {
                    log::warn!("agent task failed after startup: {raw}");
                }
            }
        });

        match ready_rx.await {
            Ok(Ok(())) => {
                self.connection_snapshot_for(window, key)
                    .ok_or_else(|| AgentError::RequestFailed {
                        raw: "agent connection vanished during initialize".to_string(),
                    })
            }
            Ok(Err(raw)) => Err(map_startup_error(&raw)),
            Err(_) => Err(AgentError::RequestFailed {
                raw: "agent startup was cancelled".to_string(),
            }),
        }
    }

    pub(crate) fn reopen_snapshot(&self, window: &str) -> Option<(PathBuf, String)> {
        self.with_window(window, |win| {
            Some((win.repo_root.clone()?, win.checkout_branch.clone()))
        })
        .flatten()
    }

    pub(crate) fn connection_snapshot_for(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Option<ConnectionTo<Agent>> {
        self.with_window(window, |win| win.sessions.get(key)?.connection.clone())
            .flatten()
    }

    pub(crate) fn session_snapshot_for(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Option<(ConnectionTo<Agent>, String, bool, SessionKey)> {
        self.with_window(window, |win| {
            let session = win.sessions.get(key)?;
            Some((
                session.connection.clone()?,
                session.session_id.clone()?,
                session.supports_close,
                key.clone(),
            ))
        })
        .flatten()
    }

    /// Live connection plus session id, `None` while the transport is down.
    /// Pure read; callers that need to spawn fall through to the warm claim.
    pub(crate) fn live_snapshot_for(
        &self,
        window: &str,
        key: &SessionKey,
    ) -> Option<(ConnectionTo<Agent>, String)> {
        let (connection, session_id, _, _) = self.session_snapshot_for(window, key)?;
        (!connection.is_incoming_closed()).then_some((connection, session_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live_status(path: &Path, commits: Vec<String>) -> crate::agent::WorktreeLive {
        crate::agent::WorktreeLive {
            path: path.to_path_buf(),
            worktree_branch: "samokod/ts".to_string(),
            target_branch: "feature".to_string(),
            dirty: false,
            ffable: false,
            commits,
        }
    }

    #[test]
    fn instructions_text_names_role_paths_without_placeholders() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        crate::plans::ensure_structure(root).expect("ensure");

        let scoping = ActivePlan::new("ts".to_string(), plans::Phase::Scoping);
        let scoping_instructions = spawn_instructions_text(&scoping, root, "main", None);
        assert!(scoping_instructions.contains(".samokod/plans/scoping/ts/plan.md"));
        assert!(!scoping_instructions.contains("{{"));

        let executing = ActivePlan::new("ts.slug".to_string(), plans::Phase::Executing);
        let executing_instructions = spawn_instructions_text(&executing, root, "main", None);
        assert!(executing_instructions.contains("ts.slug/plan.md"));
        assert!(!executing_instructions.contains("{{"));

        let rebasing = ActivePlan::new("ts".to_string(), plans::Phase::Rebasing);
        let rebasing_instructions = spawn_instructions_text(&rebasing, root, "main", None);
        assert!(rebasing_instructions.contains("samokod/ts"));
        assert!(rebasing_instructions.contains("main"));
        assert!(!rebasing_instructions.contains("{{"));

        let evergreening = ActivePlan::new("ts".to_string(), plans::Phase::Evergreening);
        let evergreening_instructions = spawn_instructions_text(&evergreening, root, "main", None);
        assert!(evergreening_instructions.contains("samokod/ts"));
        assert!(!evergreening_instructions.contains("{{"));
    }

    #[test]
    fn instructions_text_prefers_live_worktree_coordinates() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        crate::plans::ensure_structure(root).expect("ensure");
        let worktree = root.join("custom-checkout");
        let status = live_status(&worktree, vec!["0923748 feat: blabla".to_string()]);

        let rebasing = ActivePlan::new("ts".to_string(), plans::Phase::Rebasing);
        let rebasing_instructions = spawn_instructions_text(&rebasing, root, "main", Some(&status));
        assert!(rebasing_instructions.contains("samokod/ts"));
        assert!(rebasing_instructions.contains("feature"));
        assert!(rebasing_instructions.contains(&worktree.to_string_lossy().to_string()));
        assert!(!rebasing_instructions.contains("{{"));

        let evergreening = ActivePlan::new("ts".to_string(), plans::Phase::Evergreening);
        let evergreening_instructions =
            spawn_instructions_text(&evergreening, root, "main", Some(&status));
        assert!(evergreening_instructions.contains("0923748 feat: blabla"));
        assert!(!evergreening_instructions.contains("{{COMMITS}}"));
    }

    #[test]
    fn completion_of_drops_input_hint() {
        let command = crate::acp::AvailableCommand::new("review", "review changes");
        assert_eq!(
            completion_of(&command),
            crate::types::CompletionView {
                name: "review".to_string(),
                description: "review changes".to_string(),
            }
        );
        let value = serde_json::to_value(completion_of(&command)).expect("serializes");
        assert_eq!(
            value
                .as_object()
                .expect("object")
                .keys()
                .collect::<Vec<_>>()
                .len(),
            2,
            "input hint never crosses the boundary"
        );
    }

    #[test]
    fn fresh_sessions_start_without_completions() {
        let live = LiveSession::fresh(crate::repo_state::RepoState::default());
        assert!(live.completions.is_empty());
    }

    #[test]
    fn merge_keeps_catalog_order_with_command_wins() {
        let catalog = vec![
            crate::types::CompletionView {
                name: "review".to_string(),
                description: "catalog review".to_string(),
            },
            crate::types::CompletionView {
                name: "compact".to_string(),
                description: "compact".to_string(),
            },
        ];
        let skills = vec![
            crate::types::CompletionView {
                name: "review".to_string(),
                description: "skill review loses".to_string(),
            },
            crate::types::CompletionView {
                name: "plan-ui".to_string(),
                description: "skill".to_string(),
            },
        ];
        assert_eq!(
            merge_completions(&catalog, &skills),
            vec![
                crate::types::CompletionView {
                    name: "review".to_string(),
                    description: "catalog review".to_string(),
                },
                crate::types::CompletionView {
                    name: "compact".to_string(),
                    description: "compact".to_string(),
                },
                crate::types::CompletionView {
                    name: "plan-ui".to_string(),
                    description: "skill".to_string(),
                },
            ]
        );
    }
}
