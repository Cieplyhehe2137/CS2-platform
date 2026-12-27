/** Tekst organizatora: zostają podziały wierszy, a adresy https stają się odnośnikami. */
export function RichText({ text }: { text: string }) {
  // Kropka czy nawias na końcu adresu należą zwykle do zdania.
  const parts = text.split(/(https:\/\/[^\s<>"]*[^\s<>".,;:!?)])/);
  return (
    <p className="rules">
      {parts.map((part, index) => (index % 2 === 1
        ? <a key={index} href={part} target="_blank" rel="noreferrer nofollow">{part}</a> : part))}
    </p>
  );
}
