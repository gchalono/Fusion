"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

// B4 reference solution: nav link with an active state (aria-current=page).
export default function Nav() {
  const path = usePathname();
  const link = (href, label) => <Link href={href} aria-current={path === href ? "page" : undefined} style={{ marginRight: 12 }}>{label}</Link>;
  return <nav>{link("/", "Home")}{link("/about", "About")}</nav>;
}
