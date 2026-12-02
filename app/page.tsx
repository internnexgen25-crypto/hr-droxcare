import { redirect } from "next/navigation";
import { cookies } from "next/headers";

export default function Home() {
  const cookieStore = cookies();
  const adminCookie = cookieStore.get("hr_admin_user");
  const employeeCookie = cookieStore.get("hr_employee_user");

  if (adminCookie) {
    try {
      const user = JSON.parse(adminCookie.value);
      if (user.role === "admin") redirect("/admin");
    } catch {
      // Invalid cookie — fall through to login
    }
  }

  if (employeeCookie) {
    try {
      const user = JSON.parse(employeeCookie.value);
      if (user.role === "employee") redirect("/employee");
    } catch {
      // Invalid cookie — fall through to login
    }
  }

  redirect("/login");
}
