"use client";

import AuthGuard from "@/components/AuthGuard";
import FinanceBootstrap from "@/lib/FinanceBootstrap";

export default function FinancesLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGuard>
      <FinanceBootstrap>{children}</FinanceBootstrap>
    </AuthGuard>
  );
}
