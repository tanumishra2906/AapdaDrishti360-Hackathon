export default function DisasterTypeSelector({
  options = [],
  value = "",
  onChange,
  context,
  disabled = false,
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        flexWrap: "wrap",
        minWidth: 0,
      }}
    >
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          color: "var(--text-secondary)",
          fontSize: "0.72rem",
          fontWeight: 700,
          whiteSpace: "nowrap",
        }}
      >
        Disaster Type
        <select
          aria-label="Disaster Type"
          value={value}
          disabled={disabled || options.length === 0}
          onChange={(event) => onChange?.(event.target.value)}
          style={{
            minWidth: "150px",
            padding: "4px 24px 4px 8px",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            background: "#FFFFFF",
            color: "var(--text-headline)",
            fontSize: "0.76rem",
            fontWeight: 700,
          }}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {context && (
        <span
          className="mono"
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.64rem",
            lineHeight: 1.35,
            whiteSpace: "normal",
          }}
        >
          {context.region} · {context.disasterType} · {context.dataset} · Last updated: {context.lastUpdated} · {context.status}
        </span>
      )}
    </div>
  );
}
