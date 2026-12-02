import DroxcareLoader from "@/app/components/DroxcareLoader";

export default function Loading() {
  return (
    <DroxcareLoader
      label="Loading Droxcare"
      sublabel="Syncing people, attendance & payroll..."
    />
  );
}
