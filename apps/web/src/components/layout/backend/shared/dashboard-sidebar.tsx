"use client"

import * as React from "react"

import {
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar"
import { BackendSidebar } from "./backend-sidebar"
import { BackendTopbar } from "./backend-topbar"
import { AdeSidebarHostProvider } from "@/components/providers/ade-sidebar-host"

export interface DashboardSidebarProps {
  children: React.ReactNode
}

export function DashboardSidebar({ children }: DashboardSidebarProps) {
  return (
    <AdeSidebarHostProvider>
      <SidebarProvider>
        <BackendSidebar />
        <SidebarInset className="flex min-w-0 flex-col">
          <BackendTopbar />
          <main className="from-background to-muted/20 min-w-0 bg-linear-to-br p-4 sm:p-5 xl:p-6">
            {children}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </AdeSidebarHostProvider>
    
  )
}
