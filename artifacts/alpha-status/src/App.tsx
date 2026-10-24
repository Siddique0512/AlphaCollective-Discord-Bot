import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();

function Home() {
  const rows = [
    ['Balances', 'Alpha$ balances are held and changed by the bot inside Discord.'],
    ['Auctions', 'Auctions are listed, bid on, and settled in your server.'],
    ['Raids', 'Raids are submitted in Discord and reviewed by staff before they count.'],
  ];
  return (
    <main className="min-h-[100dvh] px-6 py-16 sm:py-24">
      <div className="mx-auto max-w-xl">
        <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Operational information</p>
        <h1 className="mt-3 text-4xl sm:text-5xl font-serif font-semibold">AlphaCollective</h1>
        <p className="mt-5 text-lg leading-relaxed">
          A Discord community bot for Alpha$ balances, auctions, and staff-reviewed raids.
        </p>
        <p className="mt-4 leading-relaxed text-muted-foreground">
          Every command lives in Discord. Use the bot there; nothing on this page issues commands.
        </p>
        <dl className="mt-12 border-t border-border">
          {rows.map(([t, d]) => (
            <div key={t} className="grid sm:grid-cols-[8rem_1fr] gap-1 sm:gap-6 py-4 border-b border-border">
              <dt className="font-medium">{t}</dt>
              <dd className="text-muted-foreground">{d}</dd>
            </div>
          ))}
        </dl>
        <section className="mt-12 border-l-2 border-primary pl-5">
          <h2 className="font-serif text-xl font-semibold">What this page is not</h2>
          <p className="mt-2 leading-relaxed text-muted-foreground">
            This is a static page. It does not monitor the Discord gateway and cannot show or prove that the bot is online. If the bot does not respond in Discord, contact your server staff.
          </p>
        </section>
      </div>
    </main>
  );
}

function Router() {
  return (
    // Keep a shared shell (sidebar, navbar) outside the boundary so it
    // survives a page crash.
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
