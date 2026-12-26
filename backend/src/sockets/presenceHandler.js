const activeUsers = new Map();

export const handlePresence = (io, socket) => {
  const publicUserId = socket.user.public_id;
  const username = socket.user.username;

  if (!publicUserId) {
    socket.disconnect(true);
    return;
  }

  // Track multiple connections for the same user
  let userPresence = activeUsers.get(publicUserId);

  if (!userPresence) {
    userPresence = {
      user: {
        id: publicUserId,
        username
      },
      sockets: new Set(),
      lastSeen: Date.now()
    };

    activeUsers.set(publicUserId, userPresence);
  }

  userPresence.sockets.add(socket.id);
  userPresence.lastSeen = Date.now();

  // Broadcast online status
  io.emit('presence:update', {
    user: userPresence.user,
    presence: 'online',
    last_seen: new Date(userPresence.lastSeen).toISOString()
  });

  // Receive heartbeat every 30 seconds
  socket.on('presence:heartbeat', () => {
    const currentPresence = activeUsers.get(publicUserId);

    if (currentPresence) {
      currentPresence.lastSeen = Date.now();
    }
  });

  // Handle disconnect
  socket.on('disconnect', () => {
    const currentPresence = activeUsers.get(publicUserId);

    if (!currentPresence) return;

    currentPresence.sockets.delete(socket.id);

    // Mark offline only when all connections are closed
    if (currentPresence.sockets.size === 0) {
      activeUsers.delete(publicUserId);

      io.emit('presence:update', {
        user: currentPresence.user,
        presence: 'offline',
        last_seen: new Date().toISOString()
      });
    }
  });
};