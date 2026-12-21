import { Schema, model, type Document } from 'mongoose';

export interface IOwner extends Document {
  name: string;
  email: string;
  passwordHash: string;
  createdAt: Date;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OwnerSchema = new Schema<IOwner>(
  {
    name: {
      type: String,
      required: [true, 'Owner name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: [100, 'Name must be 100 characters or fewer'],
    },
    email: {
      type: String,
      required: [true, 'Owner email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [EMAIL_REGEX, 'Please provide a valid email address'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      minlength: [20, 'Password hash appears invalid'],
    },
    createdAt: {
      type: Date,
      default: Date.now,
      immutable: true,
    },
  },
  {
    versionKey: false,
  },
);

export const Owner = model<IOwner>('Owner', OwnerSchema);
