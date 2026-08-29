#!/usr/bin/env node

const { createClient } = require('@supabase/supabase-js');
const readline = require('readline');

// Load environment variables (standard for Node.js scripts)
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const defaultUserId = process.env.DEFAULT_USER_ID;

// Validate setup
if (!supabaseUrl || !supabaseKey) {
  process.stderr.write('Error: SUPABASE_URL and either SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY must be set.\n');
  process.exit(1);
}

// Initialize Supabase Client
const supabase = createClient(supabaseUrl, supabaseKey);

// Setup Stdio Interface for line-by-line reading
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

// Logging utility to stderr (so it doesn't pollute stdout JSON-RPC)
function logError(msg, err) {
  process.stderr.write(`[MCP Error] ${msg}: ${err ? err.message || JSON.stringify(err) : ''}\n`);
}

// JSON-RPC Response helper
function sendResponse(id, result, error = null) {
  const response = { jsonrpc: '2.0', id };
  if (error) {
    response.error = error;
  } else {
    response.result = result;
  }
  process.stdout.write(JSON.stringify(response) + '\n');
}

// Tool Schemas Definition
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
          description: 'Optionally query a specific user ID. Defaults to DEFAULT_USER_ID env variable.'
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
        currentPage: { type: 'number', default: 0, description: 'Current page number.' },
        totalPages: { type: 'number', default: 0, description: 'Total page count.' },
        rating: { type: 'number', minimum: 1, maximum: 5, description: 'Star rating (1 to 5).' },
        notes: { type: 'string', description: 'Personal reading notes.' },
        fileUrl: { type: 'string', description: 'Link to stored PDF/EPUB file.' },
        fileType: { type: 'string', description: 'File format (epub or pdf).' },
        language: { type: 'string', description: 'Language of the book (e.g. en).' },
        userId: { type: 'string', description: 'Override target user ID.' }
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
    description: 'Search for books online using Google Books API with OpenLibrary fallback (mirrors app book API).',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Search term (e.g. name of book or author).' }
      }
    }
  },
  {
    name: 'list_authors',
    description: 'List favorite authors from the tracker database.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'Override target user ID.' },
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
        userId: { type: 'string', description: 'Override target user ID.' }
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
        bookId: { type: 'string', description: 'The UUID of the associated book (optional).' },
        durationMinutes: { type: 'number', description: 'Length of reading session in minutes.' },
        userId: { type: 'string', description: 'Override target user ID.' }
      }
    }
  }
];

// Helper to resolve user_id
function getUserId(argUserId) {
  const uid = argUserId || defaultUserId;
  if (!uid) {
    throw new Error('User ID is required. Please set DEFAULT_USER_ID env variable or pass userId parameter.');
  }
  return uid;
}

// Request Handler mapping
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
    
    // Map camelCase fields to snake_case DB columns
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

    // 1. Google Books API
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

    // 2. OpenLibrary Fallback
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
        logError('OpenLibrary fallback failed', err);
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

// Process JSON-RPC lines
rl.on('line', async (line) => {
  if (!line.trim()) return;

  let request;
  try {
    request = JSON.parse(line);
  } catch (err) {
    sendResponse(null, null, { code: -32700, message: 'Parse error' });
    return;
  }

  const { method, params, id } = request;

  if (method === 'initialize') {
    sendResponse(id, {
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: 'book-tracker-mcp',
        version: '1.0.0'
      }
    });
    return;
  }

  if (method === 'tools/list') {
    sendResponse(id, { tools });
    return;
  }

  if (method === 'tools/call') {
    const { name, arguments: args } = params || {};
    const handler = handlers[name];

    if (!handler) {
      sendResponse(id, null, {
        code: -32601,
        message: `Tool not found: ${name}`
      });
      return;
    }

    try {
      const result = await handler(args || {});
      // MCP format requires text/content wrapper in responses
      sendResponse(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }
        ]
      });
    } catch (err) {
      logError(`Error executing tool ${name}`, err);
      sendResponse(id, null, {
        code: -32603,
        message: err.message || 'Internal error'
      });
    }
    return;
  }

  // Unknown method
  if (id !== undefined) {
    sendResponse(id, null, { code: -32601, message: 'Method not found' });
  }
});
