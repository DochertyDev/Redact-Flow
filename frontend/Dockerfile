# Use an official Node.js runtime as a parent image
FROM node:20-alpine

# Set the working directory in the container
WORKDIR /app

# Copy package.json and package-lock.json
COPY package*.json ./

# Install frontend dependencies
RUN npm ci --no-audit --no-fund

# Copy the rest of the application code
COPY . .

# Expose the port the app runs on
EXPOSE 5173


# Improved CMD to show errors in logs
CMD npm run dev -- --host 0.0.0.0
