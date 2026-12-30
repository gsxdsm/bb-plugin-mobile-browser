import {
  definePluginApp,
  experimental_lazy,
  experimental_useAppPanel,
  type PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MOBILE_BROWSER_DIRECTIVE_ID } from "./annotations";

const MobileBrowserPanel = experimental_lazy(() =>
  import("./components/mobile-browser-panel").then((m) => ({
    default: m.MobileBrowserPanel,
  })),
);

const MOBILE_BROWSER_TAB = {
  id: "mobile-browser",
  context: { kind: "thread" as const },
  availability: "action" as const,
};

function MobileBrowserDirective({ attributes }: PluginMessageDirectiveProps) {
  const panel = experimental_useAppPanel();
  const sessionId = attributes.session?.trim() ?? "";

  return (
    <div className="my-2 flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <Icon name="Globe" className="size-4 shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-foreground">
            Interactive Mobile Browser
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            Tap, scroll, type, or pin &amp; draw annotations for the agent
          </div>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        className="h-7 shrink-0 text-xs"
        onClick={() => {
          panel.openTab({
            tab: MOBILE_BROWSER_TAB,
            params: sessionId ? { sessionId } : null,
            title: "Mobile Browser",
          });
        }}
      >
        Open
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "mobile-browser",
    title: "Mobile Browser",
    icon: "Globe",
    layout: "flush",
    component: MobileBrowserPanel,
    run: ({ panel }) => {
      panel.openTab({
        tab: MOBILE_BROWSER_TAB,
        title: "Mobile Browser",
      });
    },
  });

  app.slots.experimental_threadAction({
    id: "open-mobile-browser",
    title: "Mobile Browser",
    icon: "Globe",
    group: "open",
    placement: "header",
    useData: () => null,
    item: ({ panel }) => ({
      label: "Mobile Browser",
      icon: "Globe",
      run: () => {
        panel.toggleTab({
          tab: MOBILE_BROWSER_TAB,
          title: "Mobile Browser",
        });
      },
    }),
  });

  app.composer.customize({
    id: "mobile-browser-launcher",
    scopes: ["thread"],
    plusMenu: [
      {
        id: "open-mobile-browser",
        label: "Mobile Browser",
        description: "Co-browse live and annotate elements for the agent",
        icon: "Globe",
        run: ({ panel }) => {
          panel.openTab({
            tab: MOBILE_BROWSER_TAB,
            title: "Mobile Browser",
          });
        },
      },
    ],
  });

  app.slots.messageDirective({
    id: MOBILE_BROWSER_DIRECTIVE_ID,
    component: MobileBrowserDirective,
  });
});
