import Nav from "./nav";

export const metadata = { title: "B4 site" };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
      <body style={{ fontFamily: "sans-serif", margin: 0, padding: 16 }}>
        <Nav />
        {children}
      </body>
    </html>
  );
}
