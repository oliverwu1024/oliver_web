export {};

/* ── Data ── */

const education = [
  {
    degree: "Master of Data Science",
    school: "Monash University",
    gpa: "HD 80.9 | Thesis: 91",
    details: [
      "Thesis: Combining Full Bayesian Inference with Prior-Fitted Networks for Time Series Forecasting",
      "Supervisors: Dr. Angus Dempster, Dr. Christoph Bergmeir, Prof. Daniel Schmidt",
      "Focus: ML, Deep Learning, Probabilistic Modelling, Data Engineering, Statistical Methods",
    ],
  },
];

const experience: {
  title: string;
  company: string;
  period: string;
  points: string[];
}[] = [
  {
    title: "Full-Stack Developer",
    company: "Recam Pty Ltd (recam.com.au)",
    period: "Apr 2025 — Oct 2026",
    points: [
      "Developed and maintained a full-stack real estate management system using C#, ASP.NET Core Web API, Entity Framework Core, Azure Functions with API Management and a React front-end, helping agents manage property listings, bookings and client transactions at <250ms p95 API response times.",
      "Built a microservice-oriented .NET backend following SOLID principles and clean architecture, separating property listing, booking and notification concerns into independently deployable services.",
      "Developed 15+ REST API endpoints with the repository pattern and Entity Framework Core, implementing advanced pagination, filtering and sorting across properties, agents and bookings on SQL Server, improving query performance by 55%.",
      "Built responsive React and TypeScript interfaces with Tailwind CSS for property listings, agent dashboards and booking management, consuming the ASP.NET Core APIs and translating Figma designs into accessible, user-friendly screens.",
      "Documented all API contracts with OpenAPI/Swagger and mapped DTOs with AutoMapper, enforcing request validation through FluentValidation.",
      "Implemented authentication and authorization with ASP.NET Identity and JWT, supporting role-based and policy-based access control for agents, agency admins and clients.",
      "Implemented event-driven workflows using Azure Service Bus and Logic Apps for asynchronous booking confirmations, listing status updates and Stripe payment events, reducing downstream coupling between booking and notification services by 70%.",
      "Added Node.js utilities for webhook testing and integration tooling alongside the .NET services.",
      "Applied xUnit and Moq to mock injected dependencies, achieving 85% test coverage across service and controller layers with 100+ unit and integration tests, and reducing production defects by 40%.",
      "Automated builds, tests and deployments with GitHub Actions CI/CD on every pull request across DEV and STAGING environments for the .NET API backend.",
      "Monitored production reliability with Azure Monitor logs, metrics and alarms across Function Apps and API Management, resolving 95%+ of alerts within SLA and contributing 10+ runbook entries that cut mean time to recovery by 35%.",
      "Refactored legacy C# code to reduce technical debt, and tuned SQL Server queries and indexes to improve performance, maintainability and reliability.",
      "Used GitHub Copilot and Claude Code to speed up scaffolding, refactoring and test writing, reviewing all generated code against team standards.",
    ],
  },
];

/* ── Components ── */

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xl font-bold text-foreground mb-6 flex items-center gap-2">
      <span className="w-2.5 h-2.5 rounded-full bg-accent inline-block" />
      {children}
    </h3>
  );
}

function TimelineEntry({
  title,
  subtitle,
  period,
  badge,
  points,
}: {
  title: string;
  subtitle: string;
  period?: string;
  badge?: string;
  points?: string[];
}) {
  return (
    <div className="relative pl-8 pb-8 border-l border-foreground/10 last:pb-0">
      <div className="absolute left-0 top-1.5 w-3 h-3 rounded-full bg-surface-2 border-2 border-accent/60 -translate-x-[7px]" />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 mb-1">
        <span className="text-base font-semibold text-foreground">
          {title}
        </span>
        {period && (
          <span className="text-sm font-mono text-muted">{period}</span>
        )}
      </div>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-sm text-muted">{subtitle}</span>
        {badge && (
          <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-accent/10 text-accent border border-accent/20">
            {badge}
          </span>
        )}
      </div>
      {points && points.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {points.map((p, i) => (
            <li key={i} className="text-sm text-muted/80 leading-relaxed flex gap-2">
              <span className="text-accent/50 mt-0.5">&#8250;</span>
              {p}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ── Main ── */

export default function ResumeSection() {
  return (
    <div className="grid lg:grid-cols-2 gap-12 lg:gap-16">
      {/* ── Left column: Education ── */}
      <div>
        <SectionTitle>Education</SectionTitle>
        <div>
          {education.map((ed) => (
            <TimelineEntry
              key={ed.degree}
              title={ed.degree}
              subtitle={ed.school}
              badge={ed.gpa}
              points={ed.details}

            />
          ))}
        </div>
      </div>

      {/* ── Right column: Experience ── */}
      <div>
        <SectionTitle>Experience</SectionTitle>
        <div>
          {experience.map((exp) => (
            <TimelineEntry
              key={exp.title + exp.company}
              title={exp.title}
              subtitle={exp.company}
              period={exp.period}
              points={exp.points}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
