import React, { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";

export interface WorkspaceSummarySnapshot {
  workspaceId: string;
  workspaceToken: string;
  revision: number;
  filename: string;
  targetPlatform: "shopify" | "monday";
  readyToImportCount: number;
  blockedCount: number;
  totalRows: number;
  sheetNames?: string[];
  activeSheet?: string;
}

export interface ImportChatMountProps {
  snapshot: WorkspaceSummarySnapshot;
  onWorkspaceUpdated: (updated: unknown) => void;
  onWorkspaceCleared: (newRevision: number) => void;
  onClose: () => void;
}

interface ProposalOutput {
  proposalId: string;
  expectedRevision: number;
  title: string;
  explanation: string;
  affectedExamples?: string[];
  dryRunImpact?: {
    before: { readyToImportCount: number; quarantinedErrorCount: number; createCount: number; updateCount: number; archiveMissingCount?: number };
    after: { readyToImportCount: number; quarantinedErrorCount: number; createCount: number; updateCount: number; archiveMissingCount?: number };
  };
  error?: string;
}

const TOOL_LABELS: Record<string, string> = {
  inspect_import_summary: "Checking import summary",
  inspect_quarantined_rows: "Checking blocked rows",
  inspect_sample_rows: "Inspecting catalog rows",
  inspect_column_profile: "Profiling column values",
  propose_workspace_mutation: "Previewing proposed change",
};

function friendlyToolName(rawName: string): string {
  const cleaned = rawName.replace(/^tool-/, "");
  return TOOL_LABELS[cleaned] || "Checking import data";
}

function isProposalOutput(val: unknown): val is ProposalOutput {
  return Boolean(
    val &&
      typeof val === "object" &&
      "proposalId" in val &&
      typeof (val as { proposalId?: unknown }).proposalId === "string"
  );
}

function ImportChatApp({
  snapshot,
  onWorkspaceUpdated,
  onWorkspaceCleared,
  onClose,
}: ImportChatMountProps) {
  const [input, setInput] = useState("");
  const [proposalStates, setProposalStates] = useState<Record<string, "idle" | "applying" | "applied" | "dismissed" | "error">>({});
  const [proposalErrors, setProposalErrors] = useState<Record<string, string>>({});
  const [clearing, setClearing] = useState(false);
  const [liveSnapshot, setLiveSnapshot] = useState<WorkspaceSummarySnapshot>(snapshot);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLiveSnapshot(snapshot);
  }, [snapshot]);

  const agent = useAgent({
    agent: "import-engineer",
    name: liveSnapshot.workspaceId,
    query: { token: liveSnapshot.workspaceToken },
  });

  const { messages, sendMessage, status, stop, clearHistory, error } = useAgentChat({
    agent,
  });

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isBusy]);

  async function handleSend(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || isBusy) return;
    setInput("");
    await sendMessage({ text });
  }

  async function handleApplyProposal(proposal: ProposalOutput) {
    const pid = proposal.proposalId;
    setProposalStates((prev) => ({ ...prev, [pid]: "applying" }));
    setProposalErrors((prev) => ({ ...prev, [pid]: "" }));
    try {
      const res = await fetch(
        `/api/v1/workspace/${encodeURIComponent(liveSnapshot.workspaceId)}/mutate`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workspace-Id": liveSnapshot.workspaceId,
            "X-Workspace-Token": liveSnapshot.workspaceToken,
          },
          body: JSON.stringify({
            workspaceId: liveSnapshot.workspaceId,
            expectedRevision: liveSnapshot.revision,
            proposalId: pid,
          }),
        }
      );
      const data = (await res.json()) as {
        error?: string;
        revision?: number;
        counts?: { readyToImportCount: number; quarantinedErrorCount: number; totalInputRows: number };
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not apply this change.");
      }
      setProposalStates((prev) => ({ ...prev, [pid]: "applied" }));
      if (typeof data.revision === "number" && data.counts) {
        setLiveSnapshot((prev) => ({
          ...prev,
          revision: data.revision!,
          readyToImportCount: data.counts!.readyToImportCount,
          blockedCount: data.counts!.quarantinedErrorCount,
          totalRows: data.counts!.totalInputRows,
        }));
      }
      onWorkspaceUpdated(data);
    } catch (err) {
      setProposalStates((prev) => ({ ...prev, [pid]: "error" }));
      setProposalErrors((prev) => ({
        ...prev,
        [pid]: err instanceof Error ? err.message : "Could not apply change.",
      }));
    }
  }

  async function handleDismissProposal(proposal: ProposalOutput) {
    const pid = proposal.proposalId;
    setProposalStates((prev) => ({ ...prev, [pid]: "dismissed" }));
    try {
      await fetch(
        `/api/v1/workspace/${encodeURIComponent(liveSnapshot.workspaceId)}/dismiss-proposal`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workspace-Id": liveSnapshot.workspaceId,
            "X-Workspace-Token": liveSnapshot.workspaceToken,
          },
          body: JSON.stringify({
            workspaceId: liveSnapshot.workspaceId,
            expectedRevision: liveSnapshot.revision,
            proposalId: pid,
          }),
        }
      );
    } catch {
      // Dismiss state already updated optimistically
    }
  }

  async function handleClearWorkspace() {
    if (clearing) return;
    setClearing(true);
    try {
      stop();
      const res = await fetch(
        `/api/v1/workspace/${encodeURIComponent(liveSnapshot.workspaceId)}/clear`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workspace-Id": liveSnapshot.workspaceId,
            "X-Workspace-Token": liveSnapshot.workspaceToken,
          },
          body: JSON.stringify({
            workspaceId: liveSnapshot.workspaceId,
            expectedRevision: liveSnapshot.revision,
          }),
        }
      );
      if (res.ok) {
        const cleared = (await res.json()) as { revision?: number };
        const nextRev = typeof cleared.revision === "number" ? cleared.revision : liveSnapshot.revision + 1;
        clearHistory();
        setLiveSnapshot((prev) => ({
          ...prev,
          revision: nextRev,
          filename: "",
          readyToImportCount: 0,
          blockedCount: 0,
          totalRows: 0,
          sheetNames: [],
          activeSheet: "",
        }));
        onWorkspaceCleared(nextRev);
      }
    } finally {
      setClearing(false);
    }
  }

  const starterPrompts =
    liveSnapshot.blockedCount > 0
      ? [
          `Inspect the ${liveSnapshot.blockedCount} blocked rows and propose fixes`,
          "Apply 1.45x retail markup rounded to .99",
          "Summarize which columns changed and what copy is protected",
        ]
      : [
          "Summarize import readiness and protected fields",
          "Apply 1.45x retail markup rounded to .99",
          "Check for any duplicate SKUs or missing items",
        ];

  return (
    <div style={styles.container}>
      <header style={styles.header}>
        <div>
          <div style={styles.titleRow}>
            <strong style={styles.title}>Import Engineer</strong>
            <span style={styles.revBadge}>r{liveSnapshot.revision}</span>
          </div>
          <div style={styles.subtitle}>
            {liveSnapshot.filename || "Active catalog"} · {liveSnapshot.readyToImportCount} ready ·{" "}
            {liveSnapshot.blockedCount} blocked
          </div>
        </div>
        <div style={styles.headerActions}>
          <button
            type="button"
            onClick={handleClearWorkspace}
            disabled={clearing || isBusy}
            style={styles.ghostBtn}
          >
            {clearing ? "Clearing…" : "Clear"}
          </button>
          <button type="button" onClick={onClose} style={styles.ghostBtn} aria-label="Close Import Engineer">
            Close
          </button>
        </div>
      </header>

      <div style={styles.messages} role="log" aria-live="polite" aria-label="Import Engineer conversation">
        {messages.length === 0 && (
          <div style={styles.emptyCard}>
            <p style={styles.emptyHeading}>Ask about blocked rows, pricing rules, or column mappings.</p>
            <p style={styles.emptyDesc}>
              Every suggested change shows exact before/after row counts and waits for your confirmation before modifying your catalog.
            </p>
            <div style={styles.promptGrid}>
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  style={styles.promptChip}
                  onClick={() => void handleSend(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          return (
            <div key={msg.id} style={isUser ? styles.userBubble : styles.assistantWrap}>
              {Array.isArray(msg.parts) &&
                msg.parts.map((part, idx) => {
                  if (part.type === "text" && part.text) {
                    return (
                      <div key={idx} style={isUser ? styles.userText : styles.assistantBubble}>
                        {part.text}
                      </div>
                    );
                  }

                  const partAny = part as unknown as {
                    type: string;
                    toolName?: string;
                    state?: string;
                    output?: unknown;
                    result?: unknown;
                  };

                  if (partAny.type.startsWith("tool-") || partAny.type === "dynamic-tool") {
                    const toolName = partAny.toolName || partAny.type;
                    const out = partAny.output ?? partAny.result;
                    const done =
                      partAny.state === "output-available" ||
                      partAny.state === "result" ||
                      out !== undefined;

                    if (isProposalOutput(out)) {
                      const pState = proposalStates[out.proposalId] || "idle";
                      const pErr = proposalErrors[out.proposalId];
                      const before = out.dryRunImpact?.before;
                      const after = out.dryRunImpact?.after;
                      return (
                        <div key={idx} style={styles.proposalCard} data-proposal-id={out.proposalId}>
                          <div style={styles.proposalHeader}>
                            <span style={styles.proposalBadge}>Proposed Change</span>
                            <strong style={styles.proposalTitle}>{out.title}</strong>
                          </div>
                          <p style={styles.proposalDesc}>{out.explanation}</p>
                          {before && after && (
                            <div style={styles.deltaStrip}>
                              <span>
                                Ready: <strong>{before.readyToImportCount}</strong> →{" "}
                                <strong>{after.readyToImportCount}</strong>
                              </span>
                              <span>
                                Blocked: <strong>{before.quarantinedErrorCount}</strong> →{" "}
                                <strong>{after.quarantinedErrorCount}</strong>
                              </span>
                            </div>
                          )}
                          {pErr && <div style={styles.errorText}>{pErr}</div>}
                          <div style={styles.proposalActions}>
                            {pState === "applied" ? (
                              <span style={styles.appliedTag}>Applied to catalog</span>
                            ) : pState === "dismissed" ? (
                              <span style={styles.dismissedTag}>Dismissed</span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  style={styles.applyBtn}
                                  disabled={pState === "applying"}
                                  onClick={() => void handleApplyProposal(out)}
                                >
                                  {pState === "applying" ? "Applying…" : "Confirm & Apply"}
                                </button>
                                <button
                                  type="button"
                                  style={styles.dismissBtn}
                                  disabled={pState === "applying"}
                                  onClick={() => void handleDismissProposal(out)}
                                >
                                  Dismiss
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={idx} style={styles.toolCard}>
                        <span style={done ? styles.toolDotDone : styles.toolDotBusy} />
                        <span>{friendlyToolName(toolName)}</span>
                        <span style={styles.toolState}>{done ? "Done" : "Running…"}</span>
                      </div>
                    );
                  }

                  return null;
                })}
            </div>
          );
        })}

        {isBusy && (
          <div style={styles.thinkingRow} role="status" aria-live="polite">
            <span style={styles.toolDotBusy} />
            <span>Import Engineer is analyzing your catalog…</span>
          </div>
        )}

        {error && (
          <div style={styles.errorBanner} role="alert">
            Could not complete that reply: {error.message}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      <form
        style={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder="Ask to fix blocked rows, remap a header, or adjust pricing…"
          rows={2}
          style={styles.textarea}
          aria-label="Message Import Engineer"
        />
        <div style={styles.composerActions}>
          {isBusy ? (
            <button type="button" onClick={() => stop()} style={styles.stopBtn}>
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!input.trim()} style={styles.sendBtn}>
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    background: "#ffffff",
    color: "#0f172a",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif',
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "0.5rem",
    padding: "0.85rem 1rem",
    background: "#181c32",
    color: "#ffffff",
    borderBottom: "1px solid rgba(199, 210, 254, 0.2)",
  },
  titleRow: { display: "flex", alignItems: "center", gap: "0.45rem" },
  title: { fontSize: "0.96rem", fontWeight: 700 },
  revBadge: {
    fontSize: "0.7rem",
    fontWeight: 700,
    background: "rgba(99, 102, 241, 0.35)",
    color: "#e0e7ff",
    padding: "0.1rem 0.4rem",
    borderRadius: "999px",
  },
  subtitle: { fontSize: "0.74rem", color: "#cbd5e1", marginTop: "0.15rem" },
  headerActions: { display: "flex", gap: "0.4rem" },
  ghostBtn: {
    background: "rgba(255,255,255,0.1)",
    color: "#ffffff",
    border: "1px solid rgba(255,255,255,0.25)",
    borderRadius: "6px",
    padding: "0.35rem 0.65rem",
    fontSize: "0.76rem",
    fontWeight: 600,
    cursor: "pointer",
  },
  messages: {
    flex: 1,
    overflowY: "auto",
    padding: "0.9rem",
    display: "flex",
    flexDirection: "column",
    gap: "0.7rem",
    background: "#f8fafc",
  },
  emptyCard: {
    background: "#ffffff",
    border: "1px solid #d5dce6",
    borderRadius: "10px",
    padding: "0.9rem",
  },
  emptyHeading: { margin: "0 0 0.3rem", fontWeight: 700, fontSize: "0.88rem", color: "#181c32" },
  emptyDesc: { margin: "0 0 0.7rem", fontSize: "0.8rem", color: "#475569" },
  promptGrid: { display: "flex", flexDirection: "column", gap: "0.4rem" },
  promptChip: {
    textAlign: "left",
    background: "#eef2ff",
    color: "#312e81",
    border: "1px solid #c7d2fe",
    borderRadius: "8px",
    padding: "0.5rem 0.7rem",
    fontSize: "0.8rem",
    fontWeight: 600,
    cursor: "pointer",
  },
  userBubble: { display: "flex", justifyContent: "flex-end" },
  userText: {
    background: "#4338ca",
    color: "#ffffff",
    padding: "0.55rem 0.8rem",
    borderRadius: "12px 12px 2px 12px",
    maxWidth: "85%",
    fontSize: "0.84rem",
    whiteSpace: "pre-wrap",
  },
  assistantWrap: { display: "flex", flexDirection: "column", gap: "0.45rem", maxWidth: "95%" },
  assistantBubble: {
    background: "#ffffff",
    border: "1px solid #d5dce6",
    color: "#0f172a",
    padding: "0.6rem 0.85rem",
    borderRadius: "12px 12px 12px 2px",
    fontSize: "0.84rem",
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
  },
  toolCard: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.45rem",
    background: "#eef2ff",
    border: "1px solid #c7d2fe",
    color: "#312e81",
    borderRadius: "8px",
    padding: "0.35rem 0.65rem",
    fontSize: "0.76rem",
    fontWeight: 600,
    width: "fit-content",
  },
  toolDotDone: { width: "8px", height: "8px", borderRadius: "50%", background: "#059669" },
  toolDotBusy: { width: "8px", height: "8px", borderRadius: "50%", background: "#4338ca" },
  toolState: { color: "#475569", fontWeight: 500, marginLeft: "0.2rem" },
  proposalCard: {
    background: "#ffffff",
    border: "1.5px solid #4338ca",
    borderRadius: "10px",
    padding: "0.75rem 0.85rem",
    display: "flex",
    flexDirection: "column",
    gap: "0.45rem",
  },
  proposalHeader: { display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" },
  proposalBadge: {
    fontSize: "0.68rem",
    fontWeight: 700,
    textTransform: "uppercase",
    background: "#eef2ff",
    color: "#3730a3",
    padding: "0.14rem 0.45rem",
    borderRadius: "4px",
  },
  proposalTitle: { fontSize: "0.86rem", color: "#181c32" },
  proposalDesc: { margin: 0, fontSize: "0.8rem", color: "#334155" },
  deltaStrip: {
    display: "flex",
    gap: "0.9rem",
    flexWrap: "wrap",
    fontSize: "0.78rem",
    background: "#f1f5f9",
    padding: "0.4rem 0.6rem",
    borderRadius: "6px",
    color: "#0f172a",
  },
  proposalActions: { display: "flex", gap: "0.5rem", alignItems: "center", marginTop: "0.2rem" },
  applyBtn: {
    background: "#4338ca",
    color: "#ffffff",
    border: "1px solid #4338ca",
    borderRadius: "7px",
    padding: "0.45rem 0.8rem",
    fontSize: "0.8rem",
    fontWeight: 700,
    cursor: "pointer",
  },
  dismissBtn: {
    background: "#ffffff",
    color: "#334155",
    border: "1px solid #cbd5e1",
    borderRadius: "7px",
    padding: "0.45rem 0.75rem",
    fontSize: "0.8rem",
    fontWeight: 600,
    cursor: "pointer",
  },
  appliedTag: { fontSize: "0.78rem", fontWeight: 700, color: "#065f46" },
  dismissedTag: { fontSize: "0.78rem", fontWeight: 600, color: "#64748b" },
  thinkingRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.45rem",
    fontSize: "0.78rem",
    color: "#4338ca",
    padding: "0.25rem 0.4rem",
  },
  errorBanner: {
    background: "#fef2f2",
    border: "1px solid #fca5a5",
    color: "#991b1b",
    padding: "0.5rem 0.7rem",
    borderRadius: "8px",
    fontSize: "0.8rem",
  },
  errorText: { color: "#991b1b", fontSize: "0.76rem", fontWeight: 600 },
  composer: {
    borderTop: "1px solid #d5dce6",
    padding: "0.7rem 0.85rem",
    background: "#ffffff",
    display: "flex",
    gap: "0.5rem",
    alignItems: "flex-end",
  },
  textarea: {
    flex: 1,
    fontFamily: "inherit",
    fontSize: "0.86rem",
    padding: "0.5rem 0.65rem",
    border: "1px solid #64748b",
    borderRadius: "8px",
    resize: "none",
    minHeight: "44px",
  },
  composerActions: { display: "flex", flexDirection: "column" },
  sendBtn: {
    background: "#4338ca",
    color: "#ffffff",
    border: "none",
    borderRadius: "8px",
    padding: "0.6rem 0.95rem",
    fontSize: "0.84rem",
    fontWeight: 700,
    cursor: "pointer",
    minHeight: "44px",
  },
  stopBtn: {
    background: "#991b1b",
    color: "#ffffff",
    border: "none",
    borderRadius: "8px",
    padding: "0.6rem 0.95rem",
    fontSize: "0.84rem",
    fontWeight: 700,
    cursor: "pointer",
    minHeight: "44px",
  },
};

const activeRoots = new WeakMap<HTMLElement, Root>();

export function mountImportChat(container: HTMLElement, props: ImportChatMountProps): () => void {
  let root = activeRoots.get(container);
  if (!root) {
    root = createRoot(container);
    activeRoots.set(container, root);
  }
  root.render(<ImportChatApp {...props} />);
  return () => {
    const existing = activeRoots.get(container);
    if (existing) {
      existing.unmount();
      activeRoots.delete(container);
    }
  };
}
