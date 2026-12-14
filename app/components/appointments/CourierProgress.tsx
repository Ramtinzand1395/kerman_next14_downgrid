import type { courierWorkflow } from "@/lib/appointments/courier-policy";

export default function CourierProgress({ workflow }: { workflow: ReturnType<typeof courierWorkflow> }) {
  if (!workflow) return null;
  return (
    <ol aria-label="مراحل سفارش پیک" className="grid grid-cols-2 gap-1.5 rounded-2xl border border-blue-100 bg-slate-50 p-3 text-xs sm:grid-cols-3">
      {workflow.stages.map(({ label, done }, index) => {
        const current = index === workflow.current;
        return (
          <li key={label} aria-current={current ? "step" : undefined}
            className={`rounded-lg px-2 py-1.5 ${done ? "bg-emerald-100 font-bold text-emerald-900" : current ? "bg-blue-100 font-black text-blue-900 ring-1 ring-blue-300" : "text-slate-500"}`}>
            {done && <span aria-hidden="true">✓ </span>}{label}
          </li>
        );
      })}
    </ol>
  );
}
