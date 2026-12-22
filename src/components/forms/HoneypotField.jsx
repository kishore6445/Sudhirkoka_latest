const hiddenStyle = {
  position: "absolute",
  left: "-10000px",
  top: "auto",
  width: "1px",
  height: "1px",
  overflow: "hidden",
};

/**
 * Invisible to people and screen readers; bots that auto-fill every input
 * fill it in, which lets the server discard their submission.
 */
export default function HoneypotField({ inputRef }) {
  return (
    <div style={hiddenStyle} aria-hidden="true">
      <label htmlFor="website-field">Leave this field empty</label>
      <input
        ref={inputRef}
        id="website-field"
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        defaultValue=""
      />
    </div>
  );
}
