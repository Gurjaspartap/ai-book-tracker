#!/usr/bin/env node

const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const defaultUserId = process.env.DEFAULT_USER_ID;

// Validate setup
if (!supabaseUrl || !supabaseKey) {
  console.error('Error: SUPABASE_URL and either SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY must be set.');
  process.exit(1);
}

// Initialize Supabase Client
const supabase = createClient(supabaseUrl, supabaseKey);

const app = express();
app.use(express.json());

// Enable CORS
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Map of active SSE client streams
const clients = new Map();

// Tool definitions
const tools = [
  {
    name: 'list_books',
    description: 'Retrieve tracked books from the database. Can optionally filter by read status.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['will-read', 'reading', 'completed', 'not-completed'],
          description: 'Filter books by status.'
        },
        userId: {
          type: 'string',
          description: 'Optionally query a specific user ID.'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of books to retrieve (default: 50).'
        }
      }
    }
  },
  {
    name: 'add_book',
    description: 'Add a new book to the tracking list.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', description: 'The title of the book.' },
        author: { type: 'string', description: 'The author of the book.' },
        description: { type: 'string', description: 'Brief description/synopsis.' },
        coverUrl: { type: 'string', description: 'URL of the book cover image.' },
        status: {
          type: 'string',
          enum: ['will-read', 'reading', 'completed', 'not-completed'],
          default: 'will-read',
          description: 'Initial reading status.'
        },
        currentPage: { type: 'number', default: 0 },
        totalPages: { type: 'number', default: 0 },
        rating: { type: 'number', minimum: 1, maximum: 5 },
        notes: { type: 'string' },
        fileUrl: { type: 'string' },
        fileType: { type: 'string' },
        language: { type: 'string' },
        userId: { type: 'string' }
      }
    }
  },
  {
    name: 'update_book',
    description: 'Update reading progress, rating, notes, or details of an existing book.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'The UUID of the book in database.' },
        title: { type: 'string' },
        author: { type: 'string' },
        description: { type: 'string' },
        coverUrl: { type: 'string' },
        status: { type: 'string', enum: ['will-read', 'reading', 'completed', 'not-completed'] },
        currentPage: { type: 'number' },
        totalPages: { type: 'number' },
        rating: { type: 'number', minimum: 1, maximum: 5 },
        notes: { type: 'string' },
        fileUrl: { type: 'string' },
        fileType: { type: 'string' },
        language: { type: 'string' }
      }
    }
  },
  {
    name: 'delete_book',
    description: 'Remove a book from the database.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'The UUID of the book to delete.' }
      }
    }
  },
  {
    name: 'search_books_online',
    description: 'Search for books online using Google Books API with OpenLibrary fallback.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Search term.' }
      }
    }
  },
  {
    name: 'list_authors',
    description: 'List favorite authors from the tracker database.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string' },
        limit: { type: 'number', default: 20 }
      }
    }
  },
  {
    name: 'add_author',
    description: 'Add a new favorite author to the database.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'The author name.' },
        bio: { type: 'string', description: 'Short bio/information.' },
        userId: { type: 'string' }
      }
    }
  },
  {
    name: 'add_reading_session',
    description: 'Log a new reading time session duration (timer log).',
    inputSchema: {
      type: 'object',
      required: ['durationMinutes'],
      properties: {
        bookId: { type: 'string' },
        durationMinutes: { type: 'number' },
        userId: { type: 'string' }
      }
    }
  }
];

// Resolves user_id
function getUserId(argUserId) {
  const uid = argUserId || defaultUserId;
  if (!uid) {
    throw new Error('User ID is required. Please set DEFAULT_USER_ID env variable or pass userId parameter.');
  }
  return uid;
}

// Tool Handlers
const handlers = {
  list_books: async (args) => {
    const uid = getUserId(args.userId);
    let query = supabase.from('books').select('*').eq('user_id', uid);
    if (args.status) {
      query = query.eq('status', args.status);
    }
    const limit = args.limit || 50;
    query = query.limit(limit).order('updated_at', { ascending: false });

    const { data, error } = await query;
    if (error) throw error;
    return { books: data };
  },

  add_book: async (args) => {
    const uid = getUserId(args.userId);
    const bookData = {
      user_id: uid,
      title: args.title,
      author: args.author || null,
      description: args.description || null,
      cover_url: args.coverUrl || null,
      status: args.status || 'will-read',
      current_page: args.currentPage || 0,
      total_pages: args.totalPages || 0,
      rating: args.rating || null,
      notes: args.notes || null,
      file_url: args.fileUrl || null,
      file_type: args.fileType || null,
      language: args.language || null
    };

    const { data, error } = await supabase
      .from('books')
      .insert(bookData)
      .select()
      .single();

    if (error) throw error;
    return { book: data };
  },

  update_book: async (args) => {
    const { id, ...fields } = args;
    const updateData = {};
    
    if (fields.title !== undefined) updateData.title = fields.title;
    if (fields.author !== undefined) updateData.author = fields.author;
    if (fields.description !== undefined) updateData.description = fields.description;
    if (fields.coverUrl !== undefined) updateData.cover_url = fields.coverUrl;
    if (fields.status !== undefined) updateData.status = fields.status;
    if (fields.currentPage !== undefined) updateData.current_page = fields.currentPage;
    if (fields.totalPages !== undefined) updateData.total_pages = fields.totalPages;
    if (fields.rating !== undefined) updateData.rating = fields.rating;
    if (fields.notes !== undefined) updateData.notes = fields.notes;
    if (fields.fileUrl !== undefined) updateData.file_url = fields.fileUrl;
    if (fields.fileType !== undefined) updateData.file_type = fields.fileType;
    if (fields.language !== undefined) updateData.language = fields.language;

    updateData.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('books')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    return { book: data };
  },

  delete_book: async (args) => {
    const { error } = await supabase
      .from('books')
      .delete()
      .eq('id', args.id);

    if (error) throw error;
    return { success: true, message: `Book ${args.id} deleted successfully.` };
  },

  search_books_online: async (args) => {
    const query = args.query;
    let items = [];
    let googleFailed = false;

    try {
      const googleUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=8`;
      const res = await fetch(googleUrl, { headers: { 'Accept': 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        if (data.items && data.items.length > 0) {
          items = data.items.map(item => ({
            id: item.id,
            title: item.volumeInfo.title,
            authors: item.volumeInfo.authors || [],
            description: item.volumeInfo.description || '',
            coverUrl: item.volumeInfo.imageLinks?.thumbnail || item.volumeInfo.imageLinks?.smallThumbnail || '',
            pageCount: item.volumeInfo.pageCount || 0,
            categories: item.volumeInfo.categories || [],
            language: item.volumeInfo.language || 'en'
          }));
        }
      } else {
        googleFailed = true;
      }
    } catch (err) {
      googleFailed = true;
    }

    if (googleFailed || items.length === 0) {
      try {
        const fields = 'key,title,author_name,cover_i,subject,number_of_pages_median,first_publish_year,language';
        const olUrl = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&fields=${fields}&limit=8`;
        const res = await fetch(olUrl, {
          headers: { 'Accept': 'application/json', 'User-Agent': 'BookTrackerMCP/1.0' }
        });
        if (res.ok) {
          const data = await res.json();
          items = (data.docs || []).map(doc => {
            const coverId = doc.cover_i;
            return {
              id: `ol_${doc.key.split('/').pop()}`,
              title: doc.title,
              authors: doc.author_name || [],
              description: doc.first_publish_year ? `Published: ${doc.first_publish_year}. (OpenLibrary fallback)` : '',
              coverUrl: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : '',
              pageCount: doc.number_of_pages_median || 0,
              categories: (doc.subject || []).slice(0, 5),
              language: doc.language?.[0] === 'eng' ? 'en' : (doc.language?.[0] || 'en')
            };
          });
        }
      } catch (err) {
        console.error('OpenLibrary fallback failed in SSE mode:', err);
      }
    }

    return { results: items };
  },

  list_authors: async (args) => {
    const uid = getUserId(args.userId);
    const limit = args.limit || 20;
    const { data, error } = await supabase
      .from('favorite_authors')
      .select('*')
      .eq('user_id', uid)
      .limit(limit)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { authors: data };
  },

  add_author: async (args) => {
    const uid = getUserId(args.userId);
    const { data, error } = await supabase
      .from('favorite_authors')
      .insert({
        user_id: uid,
        name: args.name,
        bio: args.bio || null
      })
      .select()
      .single();

    if (error) throw error;
    return { author: data };
  },

  add_reading_session: async (args) => {
    const uid = getUserId(args.userId);
    const { data, error } = await supabase
      .from('reading_sessions')
      .insert({
        user_id: uid,
        book_id: args.bookId || null,
        duration_minutes: args.durationMinutes
      })
      .select()
      .single();

    if (error) throw error;
    return { session: data };
  }
};

// SSE Connection Endpoint
app.get('/sse', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  const clientId = crypto.randomUUID();
  clients.set(clientId, res);

  console.log(`[SSE] Client connected: ${clientId}. Active clients: ${clients.size}`);

  // Send endpoint registration to client
  res.write(`event: endpoint\ndata: /message?clientId=${clientId}\n\n`);

  req.on('close', () => {
    clients.delete(clientId);
    console.log(`[SSE] Client disconnected: ${clientId}. Active clients: ${clients.size}`);
  });
});

// JSON-RPC Message Endpoint
app.post('/message', async (req, res) => {
  const clientId = req.query.clientId;
  const clientResponse = clients.get(clientId);

  if (!clientResponse) {
    return res.status(404).send('Client connection not found or expired');
  }

  const { jsonrpc, method, params, id } = req.body || {};
  let result = null;
  let error = null;

  try {
    if (method === 'initialize') {
      result = {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {}
        },
        serverInfo: {
          name: 'book-tracker-mcp-sse',
          version: '1.0.0'
        }
      };
    } else if (method === 'tools/list') {
      result = { tools };
    } else if (method === 'tools/call') {
      const { name, arguments: args } = params || {};
      const handler = handlers[name];

      if (!handler) {
        error = { code: -32601, message: `Tool not found: ${name}` };
      } else {
        const handlerResult = await handler(args || {});
        // Wrap output in MCP tool-call format
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify(handlerResult, null, 2)
            }
          ]
        };
      }
    } else {
      error = { code: -32601, message: `Method not found: ${method}` };
    }
  } catch (err) {
    console.error(`[Error] Method: ${method}, error:`, err);
    error = { code: -32603, message: err.message || 'Internal handler error' };
  }

  // Push JSON-RPC response back to the client stream
  const payload = {
    jsonrpc: '2.0',
    id
  };
  if (error) {
    payload.error = error;
  } else {
    payload.result = result;
  }

  clientResponse.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
  res.status(200).send('Accepted');
});

// Root check endpoint
app.get('/', (req, res) => {
  res.send('AI Book Tracker MCP Server (SSE Host) is running. Connect to /sse.');
});

// Start Server
app.listen(PORT, () => {
  console.log(`[MCP Server] Running in SSE mode on port ${PORT}`);
});
