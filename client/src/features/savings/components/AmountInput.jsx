import { Input } from "@/components/ui/input";

/** Whole rupees, as in the challenge. The browser checks min and max. */
function AmountInput(props) {
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={1}
      step={1}
      required
      placeholder="Rs."
      {...props}
    />
  );
}

export default AmountInput;
