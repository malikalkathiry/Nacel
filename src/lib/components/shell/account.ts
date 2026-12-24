export type Account = {
	email: string;
	name: string | null;
	workspaceName: string;
	isDemo: boolean;
};

export type CrmAttention = { tasks: number; newLeads: number; replies: number };
