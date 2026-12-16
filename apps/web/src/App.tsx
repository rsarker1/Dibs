import { HomePage } from "./HomePage";
import { SessionPage } from "./SessionPage";
import { useRoute } from "./router";

export function App() {
  const route = useRoute();
  switch (route.page) {
    case "home":
      return <HomePage />;
    case "session":
      return <SessionPage key={route.joinToken} joinToken={route.joinToken} />;
    case "not-found":
      return (
        <main className="page">
          <p className="brand small">Dibs</p>
          <p>
            Nothing here. <a href="/">Start a new bill</a>
          </p>
        </main>
      );
  }
}
