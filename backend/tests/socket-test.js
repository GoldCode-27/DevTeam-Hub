import { io } from "socket.io-client";

const token = "YOUR_ACCESS_TOKEN";

const socket = io("http://localhost:8080", {
  auth: {
    token
  }
});

socket.on("connect", () => {
  console.log("Socket connected:", socket.id);
  socket.disconnect();
});

socket.on("connect_error", (error) => {
  console.error("Socket authentication failed:", error.message);
});

