require('dotenv').config();
const express = require('express');
const cors = require('cors');
const aiRoutes = require('./routes/ai.routes.js');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: "85mb" }));
app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api', aiRoutes);
app.use((err,req,res,next)=>{ console.error('Request error:',err.message); if(res.headersSent)return next(err);res.status(err.status||500).json({success:false,message:err.status===413?'Attachments exceed the request limit.':'Request failed. Please try again.'}); });

app.get('/', (req, res) => {
    res.send('Caleb AI Backend is running.');
});

app.listen(PORT, () => {
    console.log(`Caleb AI backend running on http://localhost:${PORT}`);
});