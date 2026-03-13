export type CompletedTicketSummary = {
  id: string;
  title: string;
  summary: string;
};

export type ProjectContext = {
  workspaceRoot: string;
  recentChanges: string[];
  completedTickets?: CompletedTicketSummary[];
};
