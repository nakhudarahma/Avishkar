import type { SupabaseClient } from '@supabase/supabase-js';

export type Role =
  | 'citizen'
  | 'pcrn_l1'
  | 'pcrn_l2'
  | 'pcrn_l3'
  | 'ngo'
  | 'hospital'
  | 'police'
  | 'admin';

export type AssistanceType = 'PCRN' | 'NGO' | 'HOSPITAL' | 'POLICE';

export type CaseStatus =
  | 'SUBMITTED'
  | 'PENDING_ROUTING'
  | 'ROUTING'
  | 'ASSIGNED'
  | 'ACCEPTED'
  | 'VERIFICATION'
  | 'NEEDS_SUPPORT'
  | 'VERIFIED'
  | 'NOT_VERIFIED'
  | 'ORG_PENDING'
  | 'INTERVENTION'
  | 'FOLLOW_UP'
  | 'CLOSED'
  | 'CANCELLED';

export interface Actor {
  id: string;
  email?: string;
  role: Role;
  roles: Role[];
  token: string;
}

export interface PaginationParams {
  page: number;
  limit: number;
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
}

declare global {
  namespace Express {
    interface Request {
      id?: string;
      actor?: Actor;
      db?: SupabaseClient;
    }
  }
}
