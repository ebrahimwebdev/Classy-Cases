import React, { useMemo } from 'react';
import {
  ArrowRight,
  Database,
  RefreshCw,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type { AdminCustomerRecord } from '../types';

interface AdminCustomerOverviewSectionProps {
  customers: AdminCustomerRecord[];
  loading?: boolean;
  onRefresh?: () => void;
  onOpenCustomers: () => void;
}

export function AdminCustomerOverviewSection({
  customers,
  loading = false,
  onRefresh,
  onOpenCustomers,
}: AdminCustomerOverviewSectionProps) {
  const stats = useMemo(() => {
    const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const registered = customers.filter((c) => c.isRegistered !== false);
    const totalRegisteredUsers = registered.length;
    const deactivatedAccounts = registered.filter((c) => c.status === 'deactivated').length;
    const activeAccounts = totalRegisteredUsers - deactivatedAccounts;
    const newRegistrationsLast30Days = registered.filter((c) => {
      const ts = new Date(c.createdAt || c.lastActiveAt || 0).getTime();
      return Number.isFinite(ts) && ts >= cutoffMs;
    }).length;
    return {
      totalRegisteredUsers,
      activeAccounts,
      deactivatedAccounts,
      newRegistrationsLast30Days,
    };
  }, [customers]);

  const activeRate =
    stats.totalRegisteredUsers > 0
      ? Math.round((stats.activeAccounts / stats.totalRegisteredUsers) * 100)
      : 0;

  return (
    <section
      aria-labelledby="admin-customer-overview-heading"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2
              id="admin-customer-overview-heading"
              className="text-sm font-bold text-slate-900 dark:text-slate-100"
            >
              Customer Overview
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              <Database className="w-2.5 h-2.5" />
              <span>Store Live</span>
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Registered customer accounts &amp; recent sign-up overview
          </p>
        </div>

        <div className="flex items-center gap-2">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              title="Refresh customer metrics"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenCustomers}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>Manage Customers</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total Registered Users
            </div>
            <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
              {loading && stats.totalRegisteredUsers === 0 ? '—' : stats.totalRegisteredUsers}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              {stats.deactivatedAccounts > 0
                ? `${stats.deactivatedAccounts} deactivated account${stats.deactivatedAccounts === 1 ? '' : 's'}`
                : 'Registered customer profiles'}
            </div>
          </div>
          <div className="w-11 h-11 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Active Accounts
            </div>
            <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1 tabular-nums">
              {loading && stats.totalRegisteredUsers === 0 ? '—' : stats.activeAccounts}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              {stats.totalRegisteredUsers > 0
                ? `${activeRate}% of registered accounts`
                : 'Eligible to shop & place orders'}
            </div>
          </div>
          <div className="w-11 h-11 rounded-xl bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              New Registrations (30 Days)
            </div>
            <div className="text-2xl font-bold text-sky-700 dark:text-sky-300 mt-1 tabular-nums">
              {loading && stats.totalRegisteredUsers === 0 ? '—' : stats.newRegistrationsLast30Days}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              Joined in the last 30 days
            </div>
          </div>
          <div className="w-11 h-11 rounded-xl bg-sky-100 dark:bg-sky-500/20 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
            <UserPlus className="w-5 h-5" />
          </div>
        </div>
      </div>
    </section>
  );
}
