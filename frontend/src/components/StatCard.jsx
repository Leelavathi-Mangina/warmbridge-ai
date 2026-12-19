export default function StatCard({
  title,
  value,
  icon: Icon,
  description,
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm">
      <div className="flex justify-between items-center gap-3">
        <p className="text-sm font-medium text-slate-500">
          {title}
        </p>

        {Icon && (
          <div className="bg-teal-50 text-teal-700 p-2 rounded-lg">
            <Icon size={21} />
          </div>
        )}
      </div>

      <p className="text-3xl font-bold mt-4">
        {value}
      </p>

      {description && (
        <p className="text-xs text-slate-500 mt-2">
          {description}
        </p>
      )}
    </div>
  );
}