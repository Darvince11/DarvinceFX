require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json());

// --- CONFIGURATION ---
const ALPHA_VANTAGE_KEY = process.env.ALPHA_VANTAGE_KEY;

// ⚠️ PASTE YOUR GROQ KEY INSIDE THE QUOTES BELOW ⚠️
const GROQ_API_KEY = process.env.GROQ_API_KEY; 

// --- CACHE SYSTEMS ---
let marketCache = { data: null, pair: null, timestamp: 0 };
let newsCache = { data: null, timestamp: 0 };

// --- HELPER: Fixes AI JSON errors ---
function sanitizeJSON(text) {
    try {
        const firstCurly = text.indexOf('{');
        const lastCurly = text.lastIndexOf('}');
        if (firstCurly !== -1 && lastCurly !== -1) {
            const jsonString = text.substring(firstCurly, lastCurly + 1);
            return JSON.parse(jsonString);
        }
        return null;
    } catch (error) {
        return null;
    }
}

// 1. GET FOREX DATA
app.get('/api/forex/:symbol', async (req, res) => {
    const { symbol } = req.params;
    const now = Date.now();
    
    // Cache for 15 minutes
    if (marketCache.data && marketCache.pair === symbol && (now - marketCache.timestamp < 15 * 60 * 1000)) {
        return res.json(marketCache.data);
    }

    console.log(`Fetching LIVE data for: ${symbol}...`);

    try {
        const url = `https://www.alphavantage.co/query?function=FX_INTRADAY&from_symbol=${symbol.substring(0,3)}&to_symbol=${symbol.substring(3,6)}&interval=60min&apikey=${ALPHA_VANTAGE_KEY}`;
        const response = await axios.get(url);

        if (response.data["Note"] || response.data["Information"]) {
            console.log("API LIMIT REACHED (Market). Using Mock Data.");
            return res.json(generateMockData());
        }

        const timeSeries = response.data['Time Series FX (60min)'];
        if (!timeSeries) throw new Error("No data found");

        const formattedData = Object.keys(timeSeries).map(date => ({
            time: new Date(date).getTime() / 1000,
            open: parseFloat(timeSeries[date]['1. open']),
            high: parseFloat(timeSeries[date]['2. high']),
            low: parseFloat(timeSeries[date]['3. low']),
            close: parseFloat(timeSeries[date]['4. close']),
        })).sort((a, b) => a.time - b.time);

        marketCache = { data: formattedData, pair: symbol, timestamp: now };
        res.json(formattedData);

    } catch (error) {
        console.error("Data Error:", error.message);
        res.json(generateMockData());
    }
});

// 2. GET REAL NEWS (New!)
app.get('/api/news', async (req, res) => {
    const now = Date.now();

    // Cache for 1 Hour (Save API Credits!)
    if (newsCache.data && (now - newsCache.timestamp < 60 * 60 * 1000)) {
        console.log("Serving News from Cache");
        return res.json(newsCache.data);
    }

    console.log("Fetching LIVE News...");
    try {
        // Fetch Top 10 Forex News Articles
        const url = `https://www.alphavantage.co/query?function=NEWS_SENTIMENT&topics=forex&sort=LATEST&limit=10&apikey=${ALPHA_VANTAGE_KEY}`;
        const response = await axios.get(url);

        if (response.data["Note"] || response.data["Information"] || !response.data.feed) {
            console.log("API LIMIT REACHED (News). Sending placeholders.");
            return res.json([]); // Return empty array to let frontend show placeholders
        }

        newsCache = { data: response.data.feed, timestamp: now };
        res.json(response.data.feed);

    } catch (error) {
        console.error("News Error:", error.message);
        res.json([]);
    }
});

// 3. GROQ AI ANALYST
app.post('/api/analyze', async (req, res) => {
    const { marketData, pair } = req.body;

    if (!GROQ_API_KEY || GROQ_API_KEY.includes("PASTE")) {
        return res.status(500).json({ error: "Groq Key Missing" });
    }

    const recentCandles = marketData.slice(-15);
    const currentPrice = recentCandles[recentCandles.length - 1].close;

    const prompt = `
    Act as a Senior Forex Analyst. Analyze this technical data for ${pair}.
    Current Price: ${currentPrice}
    Recent Data: ${JSON.stringify(recentCandles)}

    Task:
    1. Identify the Signal (BUY/SELL/WAIT).
    2. Determine the BEST Entry Point.
    3. Calculate Stop Loss (SL) & Take Profit (TP) (Risk 1:2).
    4. Select the best Timeframe.
    5. Define a "Sideways Exit" rule.

    Return strictly valid JSON:
    {
        "signal": "BUY/SELL/WAIT",
        "confidence": "85%",
        "entry_point": "1.xxxx",
        "stop_loss": "1.xxxx",
        "take_profit": "1.xxxx",
        "timeframe": "e.g. 1 Hour",
        "sideways_exit": "e.g. Close if flat for 4 candles",
        "duration": "e.g. Short Term",
        "reasoning": "Brief technical reason."
    }
    `;

    const callAI = async (modelName) => {
        return await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: modelName,
            messages: [
                { role: "system", content: "You are a JSON-only trading engine." }, 
                { role: "user", content: prompt }
            ],
            response_format: { type: "json_object" }
        }, {
            headers: { 
                'Authorization': `Bearer ${GROQ_API_KEY}`,
                'Content-Type': 'application/json'
            }
        });
    };

    try {
        let response;
        try {
            response = await callAI("llama-3.3-70b-versatile");
        } catch (err) {
            console.log("Switching to Backup Model...");
            response = await callAI("llama3-70b-8192");
        }

        const rawText = response.data.choices[0].message.content;
        const aiResult = sanitizeJSON(rawText);
        if (!aiResult) throw new Error("Invalid JSON from AI");
        res.json(aiResult);

    } catch (error) {
        console.error("AI Analysis Failed:", error.message);
        res.status(500).json({ error: "AI Analysis Failed" });
    }
});

function generateMockData() {
    let data = [];
    let time = Math.floor(Date.now() / 1000) - (100 * 3600);
    let price = 1.0800;
    for (let i = 0; i < 100; i++) {
        let close = price + (Math.random() - 0.5) * 0.005;
        data.push({ time, open: price, high: Math.max(price, close) + 0.001, low: Math.min(price, close) - 0.001, close });
        time += 3600; price = close;
    }
    return data;
}

app.listen(5000, () => console.log('Darvince Server (Real News Enabled) running on port 5000'));