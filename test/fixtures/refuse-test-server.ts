// Exercise fixture teardown after setup fails, without opening a socket.
Bun.serve = () => { throw new Error('B1016 fixture server setup refused'); };
