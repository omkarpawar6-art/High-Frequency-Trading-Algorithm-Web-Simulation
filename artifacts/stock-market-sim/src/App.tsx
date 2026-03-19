import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import StockMarket from "@/pages/StockMarket";

const queryClient = new QueryClient();

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <StockMarket />
    </QueryClientProvider>
  );
}

export default App;
