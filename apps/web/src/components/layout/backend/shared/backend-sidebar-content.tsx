"use client"

import * as React from "react"

import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
} from "@/components/ui/sidebar"
import MobileSidebarClose from "@/components/layout/backend/shared/mobile-sidebar-close";
import BackendSidebarMenuItems from "@/components/layout/backend/shared/backend-sidebar-menuitems";
import { useAdeSidebarHost } from "@/components/providers/ade-sidebar-host";

export function BackendSidebarContent() {
  const { registerTarget } = useAdeSidebarHost();
  return (
    <SidebarContent className="px-3 group-data-[collapsible=icon]:px-1">
      <MobileSidebarClose />
      <SidebarGroup>
        <SidebarGroupContent>
          <SidebarMenu className="space-y-1">
            <BackendSidebarMenuItems />
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
      <div ref={registerTarget} className="ade-theme-scope -mx-3 flex min-h-0 flex-1 flex-col overflow-hidden group-data-[collapsible=icon]:-mx-1" data-accent="on" />
    </SidebarContent>
  )
}
