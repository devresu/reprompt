export type RepromptMode = 'full' | 'refocus' | 'deepen' | 'organize' | 'compact';

export type RepromptDepth = 'concise' | 'balanced' | 'thorough';

export type PromptIntent =
  | 'build'
  | 'debug'
  | 'refactor'
  | 'explain'
  | 'design'
  | 'review'
  | 'write'
  | 'plan'
  | 'research'
  | 'compare'
  | 'optimize'
  | 'automate'
  | 'general';

export type TargetApp = 'all' | 'antigravity' | 'claude-code' | 'claude';

export type ApiProvider = 'anthropic' | 'gemini' | 'openai-compatible';

export interface ByokConfig {
  provider: ApiProvider;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface TokenStats {
  chars: number;
  words: number;
  lines: number;
  estimatedTokens: number;
}

export interface RubricScores {
  overall: number;
  focus: number;
  specificity: number;
  structure: number;
  constraints: number;
  efficiency: number;
}

export interface ExtractedAnchors {
  filePaths: string[];
  urls: string[];
  codeSymbols: string[];
  versions: string[];
  technologies: string[];
  constraints: string[];
  questions: string[];
  codeBlocks: string[];
  numbersAndLimits: string[];
}

export interface QualityLockReport {
  passed: boolean;
  totalAnchors: number;
  preservedAnchors: number;
  restoredAnchors: string[];
  missingAnchors: string[];
  coveragePercent: number;
}

export interface LogPruneReport {
  applied: boolean;
  ansiStripped: number;
  timestampsStripped: number;
  duplicateLinesCollapsed: number;
  stackFramesPruned: number;
  estimatedTokensSaved: number;
}

export interface PromptGap {
  id: string;
  label: string;
  question: string;
  severity: 'high' | 'medium' | 'low';
}

export interface PromptAnalysis {
  raw: string;
  cleaned: string;
  coreGoal: string;
  intent: PromptIntent;
  secondaryIntents: PromptIntent[];
  intentConfidence: number;
  complexity: 'simple' | 'moderate' | 'complex';
  clauses: string[];
  fillerRemoved: string[];
  duplicatesRemoved: number;
  pivotsResolved: string[];
  logPrune: LogPruneReport;
  anchors: ExtractedAnchors;
  gaps: PromptGap[];
  tokens: TokenStats;
  scores: RubricScores;
  isAlreadyStructured: boolean;
  hasVagueReferences: boolean;
}

export interface SavingsEstimate {
  promptTokensDelta: number;
  promptTokensPercent: number;
  estimatedReworkTurnsSaved: number;
  estimatedTotalSessionTokensSaved: number;
  qualitySafeNote: string;
}

export interface RepromptResult {
  mode: RepromptMode;
  depth: RepromptDepth;
  engine: 'local' | 'api';
  provider?: ApiProvider;
  model?: string;
  original: string;
  output: string;
  analysis: PromptAnalysis;
  outputTokens: TokenStats;
  outputScores: RubricScores;
  qualityLock: QualityLockReport;
  savings: SavingsEstimate;
  tokenDelta: number;
  tokenDeltaPercent: number;
  summary: string[];
  missingQuestions: string[];
  timestamp: string;
}

export interface AuditFinding {
  id: string;
  app: TargetApp;
  severity: 'high' | 'medium' | 'low' | 'info';
  title: string;
  detail: string;
  file?: string;
  currentTokens: number;
  estimatedSavingsTokens: number;
  action: string;
  copyableFix?: string;
}

export interface AuditedFile {
  path: string;
  label: string;
  category: 'rules' | 'skill' | 'mcp' | 'config' | 'context';
  bytes: number;
  estimatedTokens: number;
  loadedEveryTurn: boolean;
  notes?: string;
}

export interface UsageAuditReport {
  target: TargetApp;
  workspacePath: string;
  scannedAt: string;
  files: AuditedFile[];
  mcpServerCount: number;
  estimatedFixedTokensPerTurn: number;
  estimatedSavingsPerTurn: number;
  estimatedSavingsPer20Turns: number;
  efficiencyGrade: 'A' | 'B' | 'C' | 'D';
  findings: AuditFinding[];
  checklist: OptimizerGuideItem[];
  notes: string[];
}

export interface OptimizerGuideItem {
  app: TargetApp;
  title: string;
  impact: 'high' | 'medium' | 'low';
  summary: string;
  steps: string[];
}

export interface CompressionResult {
  original: string;
  compressed: string;
  originalTokens: TokenStats;
  compressedTokens: TokenStats;
  savedTokens: number;
  savedPercent: number;
  qualityLock: QualityLockReport;
  logPrune: LogPruneReport;
  techniques: string[];
}

export interface HistoryEntry {
  id: string;
  mode: RepromptMode;
  engine: 'local' | 'api';
  intent: PromptIntent;
  original: string;
  output: string;
  tokenDelta: number;
  tokenDeltaPercent: number;
  qualityCoverage: number;
  timestamp: string;
}
